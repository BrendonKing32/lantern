// Submissions, Timeline, Analytics and the theme designer load on their own
// (docs/design/split-novel-view.md, step 1). These run against a production build with a real
// service worker (playwright.sw.config.ts): every test starts with a new browser context, so
// with no service worker and empty caches, as on a first visit.
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { newChapter, openChapter, saveState, typeAtEnd } from "./lantern";

const DEFERRED = ["SubmissionsView", "TimelineView", "AnalyticsView", "ThemeDesigner", "RelationshipMap"];
/** The deferred views, and the scene parser Write loads on its own (src/sceneParser.ts). */
const WARMED = [...DEFERRED, "scenes"];
const chunk = (name: string) => new RegExp(`/assets/${name}-[^/]+\\.js$`);

/** Built files the service worker has kept. */
const cachedAssets = (page: Page) =>
  page.evaluate(async () => {
    const cache = await caches.open("lantern-assets-v1");
    return (await cache.keys()).map((r) => new URL(r.url).pathname);
  });

/** Every view chunk, and every built file this page has loaded, is kept for offline use. */
async function expectWarmed(page: Page) {
  await expect
    .poll(async () => {
      const cached = await cachedAssets(page);
      const loaded: string[] = await page.evaluate(() =>
        performance.getEntriesByType("resource").map((e) => new URL(e.name).pathname).filter((p) => p.startsWith("/assets/")),
      );
      const views = WARMED.filter((name) => !cached.some((p) => chunk(name).test(p)));
      const files = loaded.filter((p) => !cached.includes(p));
      return [...views, ...files];
    }, { timeout: 20_000 })
    .toEqual([]);
}

async function openView(page: Page, name: string) {
  await page.locator(".view-menu > summary").click();
  await page.getByRole("group", { name: "View" }).getByRole("button", { name, exact: true }).click();
}

const deferredError = (page: Page) => page.getByRole("alert").filter({ hasText: "didn't open." });

/** Fails requests for these chunks, including the service worker's, until undone. */
async function failChunks(context: BrowserContext, names: string[]) {
  const failed: string[] = [];
  const pattern = new RegExp(`/assets/(${names.join("|")})-[^/]+\\.js$`);
  await context.route(pattern, (route) => {
    failed.push(route.request().url());
    return route.abort("internetdisconnected");
  });
  return { failed, undo: () => context.unroute(pattern) };
}

test("warms the views on a first visit, then opens them, Write and export offline", async ({ page, context, request }) => {
  const chapter = await newChapter(request, "The ferry left without us.");
  await openChapter(page, chapter);
  // Scenes isn't deferred; opening it keeps the scene cards on this device for Timeline.
  await openView(page, "Scenes");
  await expect(page.getByText("Loading scene plans…")).toHaveCount(0);
  await openView(page, "Write");

  // None of the deferred views was opened, and the service worker was installed during this
  // visit, after the page had loaded its first files.
  await expectWarmed(page);
  // The novel view's own export warm-up, 4 seconds after it opens, is unchanged.
  await expect.poll(async () => (await cachedAssets(page)).some((p) => chunk("export").test(p)), { timeout: 15_000 }).toBe(true);
  // The build listed every file this deploy saved, so the next deploy deletes none of them.
  const builds: string[][] = await page.evaluate(async () => {
    const saved = await (await caches.open("lantern-shell-v2")).match("/.lantern-builds");
    return saved ? saved.json() : [];
  });
  expect(builds).toHaveLength(1);
  expect((await cachedAssets(page)).filter((p) => !builds[0].includes(p))).toEqual([]);

  await context.setOffline(true);
  await page.reload();
  await expect(page.locator(".cm-content")).toContainText("The ferry left without us.", { timeout: 15_000 });
  await typeAtEnd(page, " We waited for the next.");
  await expect(saveState(page)).toHaveText("Offline, kept on this device");

  await openView(page, "Submissions");
  await expect(page.getByRole("region", { name: "Submissions" })).toBeVisible();
  await openView(page, "Timeline");
  await expect(page.getByRole("region", { name: "Story timeline" })).toBeVisible();
  await expect(page.getByText("Offline: showing scene cards kept on this device.")).toBeVisible();
  await openView(page, "Analytics");
  await expect(page.getByText("Writing analytics needs a connection. Reconnect and try again.").or(page.getByText("The Book page needs a connection."))).toBeVisible();
  await expect(deferredError(page)).toHaveCount(0);

  // Back at Write, the draft is still there.
  await openView(page, "Write");
  await expect(page.locator(".cm-content")).toContainText("The ferry left without us. We waited for the next.");

  // Export, warmed by the novel view as before, works offline too.
  await page.locator(".desk-more > summary", { hasText: "More" }).click();
  await page.getByRole("button", { name: "Export", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: /Markdown/ }).check();
  const downloading = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Export", exact: true }).click();
  expect((await downloading).suggestedFilename()).toMatch(/\.zip$/);

  // The theme designer, from a novel's theme picker and from the shelf's.
  await page.keyboard.press("Escape");
  await page.locator(".desk-more > summary", { hasText: "More" }).click();
  await page.getByRole("combobox", { name: "Theme" }).selectOption("Design a theme…");
  await expect(page.getByRole("heading", { name: "Theme designer" })).toBeVisible();
  await page.getByRole("link", { name: "Back to shelf" }).click();
  await page.reload();
  await page.getByRole("combobox", { name: "Theme" }).selectOption("Design a theme…");
  await expect(page.getByRole("heading", { name: "Theme designer" })).toBeVisible();
  await expect(deferredError(page)).toHaveCount(0);
});

test("warms again when the connection returns after a failed attempt", async ({ page, context, request }) => {
  const chapter = await newChapter(request, "The bridge was out.");
  const blocked = await failChunks(context, DEFERRED);
  await openChapter(page, chapter);

  // Warming tried every view and failed; nothing broken was kept.
  await expect.poll(() => new Set(blocked.failed.map((u) => DEFERRED.find((n) => chunk(n).test(u)))).size, { timeout: 20_000 }).toBe(DEFERRED.length);
  expect((await cachedAssets(page)).filter((p) => DEFERRED.some((n) => chunk(n).test(p)))).toEqual([]);
  await blocked.undo();

  // It waits for the connection to come back rather than trying on a timer.
  await page.waitForTimeout(1000);
  expect((await cachedAssets(page)).filter((p) => DEFERRED.some((n) => chunk(n).test(p)))).toEqual([]);
  await expect(async () => {
    await context.setOffline(true);
    await context.setOffline(false);
    await expectWarmedQuickly(page);
  }).toPass({ timeout: 20_000 });

  await context.setOffline(true);
  await page.reload();
  await expect(page.locator(".cm-content")).toContainText("The bridge was out.", { timeout: 15_000 });
  await openView(page, "Submissions");
  await expect(page.getByRole("region", { name: "Submissions" })).toBeVisible();
});

test("keeps the scene parser for Write offline", async ({ page, context, request }) => {
  const chapter = await newChapter(request, "The ferry left.\n\n---\n\nThe dock was empty.");
  await openChapter(page, chapter);
  await expectWarmed(page);

  await context.setOffline(true);
  await page.reload();
  const editor = page.locator(".cm-content");
  await expect(editor).toContainText("The dock was empty.", { timeout: 15_000 });
  // Write loads the parser as the editor opens; offline it comes from the service worker.
  await expect.poll(() => page.evaluate(() =>
    performance.getEntriesByType("resource").some((e) => /\/assets\/scenes-[^/]+\.js$/.test(e.name)),
  ), { timeout: 10_000 }).toBe(true);
  await page.waitForTimeout(200);
  await editor.click();
  await page.keyboard.press("Control+End");
  // The chapter's own break, which only the parser can find, not the "***" used without it.
  await page.keyboard.press("ControlOrMeta+Shift+Enter");
  await expect.poll(async () => (await editor.innerText()).match(/^---$/gm)?.length).toBe(2);
  expect(await editor.innerText()).not.toContain("***");
});

async function expectWarmedQuickly(page: Page) {
  const cached = await cachedAssets(page);
  expect(DEFERRED.filter((name) => !cached.some((p) => chunk(name).test(p)))).toEqual([]);
}

test("a view that doesn't load can be left for Write and tried again", async ({ page, context, request }) => {
  const chapter = await newChapter(request, "The lighthouse keeper slept.");
  const blocked = await failChunks(context, ["SubmissionsView"]);
  await openChapter(page, chapter);
  await typeAtEnd(page, " Nobody woke him.");

  await openView(page, "Submissions");
  await expect(deferredError(page)).toContainText("Submissions didn't open.");
  // The desk is still there around the failed view.
  await expect(page.locator(".view-menu > summary")).toBeVisible();

  await page.getByRole("button", { name: "Back to Write" }).click();
  await expect(page.locator(".cm-content")).toContainText("The lighthouse keeper slept. Nobody woke him.");
  await expect(saveState(page)).toHaveText("Saved", { timeout: 15_000 });

  await openView(page, "Submissions");
  await expect(deferredError(page)).toBeVisible();
  await blocked.undo();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("region", { name: "Submissions" })).toBeVisible();
  await expect(deferredError(page)).toHaveCount(0);

  // A second visit opens at once.
  await openView(page, "Write");
  await openView(page, "Submissions");
  await expect(page.getByRole("region", { name: "Submissions" })).toBeVisible();

  // The remembered view opens on its own after a reload.
  await page.reload();
  await expect(page.getByRole("region", { name: "Submissions" })).toBeVisible({ timeout: 15_000 });
});

test("a page left open across an update offers a reload instead of blaming the connection", async ({ page, context, request }) => {
  const chapter = await newChapter(request, "The harbour had moved.");
  // As after a deploy: the old chunk is gone, and the app page names a new entry script.
  const missing = chunk("TimelineView");
  await context.route(missing, (route) => route.fulfill({ status: 404, contentType: "text/plain", body: "Not found" }));
  await openChapter(page, chapter);
  const root = (url: URL) => url.pathname === "/";
  await context.route(root, async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, body: (await res.text()).replace(/\/assets\/index-[^"]+\.js/, "/assets/index-NEWBUILD.js") });
  });

  await openView(page, "Timeline");
  await expect(deferredError(page)).toContainText("Lantern has been updated since you opened this page.");
  await expect(deferredError(page).getByRole("button", { name: "Try again" })).toHaveCount(0);
  await expect(deferredError(page).getByRole("button", { name: "Back to Write" })).toBeVisible();

  await context.unroute(root);
  await context.unroute(missing);
  await deferredError(page).getByRole("button", { name: "Reload" }).click();
  await expect(page.getByRole("region", { name: "Story timeline" })).toBeVisible({ timeout: 15_000 });
});

test("leaving a view while it loads doesn't disturb Write", async ({ page, context, request }) => {
  const chapter = await newChapter(request, "The tide came in.");
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await context.route(chunk("TimelineView"), async (route) => {
    await held;
    await route.continue();
  });
  await openChapter(page, chapter);

  await openView(page, "Timeline");
  await expect(page.getByText("Opening Timeline…").or(page.getByText("Loading scene plans…"))).toBeVisible();
  await openView(page, "Write");
  await expect(page.locator(".cm-content")).toContainText("The tide came in.");
  release();
  await page.waitForTimeout(500);
  await expect(page.locator(".cm-content")).toContainText("The tide came in.");
  await expect(deferredError(page)).toHaveCount(0);

  await openView(page, "Timeline");
  await expect(page.getByRole("region", { name: "Story timeline" })).toBeVisible();
});

test("the theme designer recovers from a failed load, from the shelf", async ({ page, context }) => {
  const blocked = await failChunks(context, ["ThemeDesigner"]);
  await page.goto("/");
  await page.goto("/#/themes");
  await expect(deferredError(page)).toContainText("The theme designer didn't open.");
  await page.getByRole("button", { name: "Back to shelf" }).click();
  await expect(page).toHaveURL(/#\/$/);

  await page.goto("/#/themes");
  await expect(deferredError(page)).toBeVisible();
  await blocked.undo();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { name: "Theme designer" })).toBeVisible();
});

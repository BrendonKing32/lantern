import { expect, test, type Page } from "@playwright/test";
import { API, historyTexts, newChapter, openChapter, saveState, serverChapter, typeAtEnd } from "./lantern";

async function chooseView(page: Page, label: string) {
  const menu = page.locator(".view-menu");
  if (await menu.count()) {
    await menu.locator("summary").click();
    await menu.getByRole("group", { name: "View" }).getByRole("button", { name: label, exact: true }).click();
    return;
  }
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: label, exact: true }).click();
}

test("uses Analytics to plan writing and review changes in the book", async ({ page, request }) => {
  // Saves name the local day, as the app's own saves do, so Best day is today in any timezone.
  const now = new Date();
  const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const chapter = await newChapter(request);
  const { projectId, chapterId } = chapter;
  expect((await request.put(`${API}/api/chapters/${chapterId}`, { data: { content: "Mara left.\n\n***\n\nTime passed slowly.", baseVersion: 0, day } })).ok()).toBe(true);
  const project = `${API}/api/projects/${projectId}`;
  const next = await request.post(`${project}/chapters`, { data: { title: "The return" } });
  expect(next.ok()).toBe(true);
  const { id: nextId } = await next.json();
  expect((await request.put(`${API}/api/chapters/${nextId}`, { data: { content: "Mara returned.", baseVersion: 0, day } })).ok()).toBe(true);
  expect((await request.post(`${project}/milestones`, { data: { name: "First draft" } })).ok()).toBe(true);
  expect((await request.put(`${API}/api/chapters/${chapterId}`, { data: { content: "Mara departed.\n\n***\n\nTime passed slowly.", baseVersion: 1, day } })).ok()).toBe(true);
  for (const id of [chapterId, nextId]) {
    const created = await request.post(`${project}/scenes`, { data: { chapterId: id } });
    expect(created.ok()).toBe(true);
    const { id: cardId } = await created.json();
    expect((await request.patch(`${API}/api/scenes/${cardId}`, { data: { characters: "Mara", link: { passage_index: 0 } } })).ok()).toBe(true);
  }
  expect((await request.post(`${API}/api/chapters/${nextId}/notes`, {
    data: { quote: "Mara returned.", prefix: "", suffix: "", body: "Check the timing." },
  })).ok()).toBe(true);
  const target_date = new Date(Date.now() + 21 * 86_400_000).toISOString().slice(0, 10);
  expect((await request.put(`${project}/target`, { data: { target_words: 1000, target_date } })).ok()).toBe(true);

  await openChapter(page, chapter);
  await chooseView(page, "Analytics");
  await expect(page.getByText("per week to meet the deadline.", { exact: false })).toBeVisible();
  // 5 words, then 2, then "left" became "departed": 7 net words today.
  const records = page.getByRole("region", { name: "Records" });
  await expect(records.locator(".analytics-card").filter({ hasText: "Best day" })).toContainText("7net words on");
  await expect(records.locator(".analytics-card").filter({ hasText: "Longest run" })).toContainText("1day writing this novel");
  const range = page.getByRole("radiogroup", { name: "Range" });
  await expect(range.getByRole("radio", { name: "30 days" })).toHaveAttribute("aria-checked", "true");
  await range.getByRole("radio", { name: "90 days" }).click();
  await expect(page.getByText("Last 90 days", { exact: true })).toBeVisible();
  await page.reload();
  await range.or(page.locator(".cm-content")).first().waitFor();
  if (!(await range.isVisible())) await chooseView(page, "Analytics");
  await expect(range.getByRole("radio", { name: "90 days" })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByText("Last 90 days", { exact: true })).toBeVisible();
  const checklist = page.getByRole("region", { name: "Revision checklist" });
  await checklist.getByRole("button", { name: "The return: 1 open margin note" }).click();
  await expect(page.getByRole("complementary", { name: "Notes for The return" }).getByText("Check the timing.")).toBeVisible();

  await chooseView(page, "Analytics");
  await page.getByRole("tab", { name: "Book" }).click();
  await page.getByRole("button", { name: "Compare with now" }).click();
  const comparison = page.getByRole("dialog", { name: "Compare First draft with now" });
  await expect(comparison.getByText(/1 edited/)).toBeVisible();
  const changed = comparison.getByRole("listitem");
  await expect(changed).toHaveCount(1);
  await expect(changed).toContainText("Edited");
  await changed.getByRole("button", { name: "Open", exact: true }).click();
  await expect(changed.getByText(/departed/)).toBeVisible();
  await expect(changed.getByRole("button", { name: /Restore/ })).toHaveCount(0);
  await comparison.getByRole("button", { name: /Back to Analytics/ }).click();

  const cast = page.getByRole("region", { name: "Character appearances" });
  await cast.getByText("Mara · 2 scenes", { exact: true }).click();
  await expect(cast.getByRole("button", { name: /The return ·/ })).toBeVisible();
  await cast.getByRole("button", { name: "Longest gap: 3 words · Returns in The return" }).click();
  await expect(page.locator(".cm-content")).toContainText("Mara returned.");
});

test("toggles selected text formatting with keyboard shortcuts and saves it", async ({ page, request }) => {
  const chapter = await newChapter(request, "Quiet night.");
  const editor = await openChapter(page, chapter);
  const prose = editor.locator(".cm-line");
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("ControlOrMeta+b");
  await expect(prose).toHaveText("**Quiet night.**");
  await page.keyboard.press("ControlOrMeta+i");
  await expect(prose).toHaveText("***Quiet night.***");
  await page.keyboard.press("ControlOrMeta+i");
  await expect(prose).toHaveText("**Quiet night.**");
  await page.keyboard.press("ControlOrMeta+b");
  await expect(prose).toHaveText("Quiet night.");
  await page.keyboard.press("ControlOrMeta+u");
  await expect(prose).toHaveText("<u>Quiet night.</u>");
  await expect(page.locator(".cm-prose-underline").first()).toHaveCSS("text-decoration-line", "underline");
  await page.keyboard.press("ControlOrMeta+Shift+x");
  await expect(prose).toHaveText("<u>~~Quiet night.~~</u>");
  await expect(saveState(page)).toHaveText("Saved");
  expect((await serverChapter(request, chapter.chapterId)).content).toBe("<u>~~Quiet night.~~</u>");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(prose).toHaveText("<u>Quiet night.</u>");
});

test("inserts links and Markdown structure, and opens the shortcut reference", async ({ page, request }) => {
  const chapter = await newChapter(request, "Quiet night.");
  const editor = await openChapter(page, chapter);
  const prose = editor.locator(".cm-line");
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");

  await page.keyboard.press("ControlOrMeta+k");
  await expect(prose).toHaveText("[Quiet night.](url)");
  await page.keyboard.type("https://example.com");
  await expect(prose).toHaveText("[Quiet night.](https://example.com)");

  await page.keyboard.press("ControlOrMeta+Alt+2");
  await expect(prose).toHaveText("## [Quiet night.](https://example.com)");
  await page.keyboard.press("ControlOrMeta+Alt+2");
  await expect(prose).toHaveText("[Quiet night.](https://example.com)");

  await page.keyboard.press("ControlOrMeta+Shift+8");
  await expect(prose).toHaveText("- [Quiet night.](https://example.com)");
  await page.keyboard.press("ControlOrMeta+Shift+7");
  await expect(prose).toHaveText("1. [Quiet night.](https://example.com)");
  await page.keyboard.press("ControlOrMeta+Shift+7");
  await expect(prose).toHaveText("[Quiet night.](https://example.com)");

  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("ControlOrMeta+Shift+c");
  await expect(prose).toHaveText("`[Quiet night.](https://example.com)`");

  await page.keyboard.press("ControlOrMeta+Shift+.");
  await expect(prose).toHaveText("> `[Quiet night.](https://example.com)`");

  await page.keyboard.press("ControlOrMeta+Shift+Slash");
  await expect(page.getByRole("dialog", { name: "Markdown shortcuts" })).toBeVisible();
  await expect(prose).toHaveText("> `[Quiet night.](https://example.com)`");
  await expect(page.getByRole("row", { name: /Numbered list/ })).toBeVisible();
  await page.getByRole("button", { name: "Close Markdown shortcuts" }).click();

  await page.getByText("Tools", { exact: true }).click();
  await page.getByRole("button", { name: "Markdown shortcuts" }).click();
  await expect(page.getByRole("dialog", { name: "Markdown shortcuts" })).toBeVisible();
  await page.getByRole("button", { name: "Close Markdown shortcuts" }).click();

  await chooseView(page, "Submissions");
  await page.getByRole("tab", { name: "Query and synopsis" }).click();
  await page.getByRole("button", { name: "Start a query letter" }).click();
  await expect(page.locator(".letter-editor .cm-content")).toBeVisible();
  await page.getByRole("button", { name: "Markdown shortcuts" }).click();
  await expect(page.getByRole("dialog", { name: "Markdown shortcuts" })).toBeVisible();
});

test("keeps writing through autosave and a reload", async ({ page, request }) => {
  const chapter = await newChapter(request, "It was a dark night.");
  const editor = await openChapter(page, chapter);

  await typeAtEnd(page, " The rain came down.");
  await expect(saveState(page)).toHaveText("Saved");
  expect((await serverChapter(request, chapter.chapterId)).content).toBe("It was a dark night. The rain came down.");

  await page.reload();
  await expect(saveState(page)).toHaveText("Saved");
  await expect(editor).toContainText("It was a dark night. The rain came down.");
});

test("keeps the live word count through edits and a remote replacement", async ({ page, request }) => {
  const chapter = await newChapter(request, "Quiet night.");
  const editor = await openChapter(page, chapter);
  const count = page.locator(".desk-status").getByText(/^\d+ words$/);
  await expect(count).toHaveText("2 words");

  await typeAtEnd(page, " Three");
  await expect(count).toHaveText("3 words");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(count).toHaveText("2 words");
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(count).toHaveText("3 words");
  await expect(saveState(page)).toHaveText("Saved");
  const saved = await serverChapter(request, chapter.chapterId);
  const remote = "Remote [two words](url)\n```\nhidden code\n```\nlast";
  expect((await request.put(`${API}/api/chapters/${chapter.chapterId}`, {
    data: { content: remote, baseVersion: saved.version },
  })).ok()).toBe(true);
  await expect(async () => {
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(editor).toContainText("hidden code", { timeout: 1_000 });
  }).toPass({ timeout: 10_000 });
  await expect(count).toHaveText("4 words");

  await typeAtEnd(page, " final");
  await expect(count).toHaveText("5 words");
  await expect(saveState(page)).toHaveText("Saved");
  await page.reload();
  await expect(saveState(page)).toHaveText("Saved");
  await expect(count).toHaveText("5 words");
});

test("keeps writing done offline and saves it on reconnecting", async ({ page, context, request }) => {
  const chapter = await newChapter(request, "It was a dark night.");
  await openChapter(page, chapter);

  await context.setOffline(true);
  await typeAtEnd(page, " Written on the train.");
  await expect(saveState(page)).toHaveText("Offline, kept on this device");
  expect(await serverChapter(request, chapter.chapterId)).toMatchObject({ content: "It was a dark night.", version: 1 });

  await context.setOffline(false);
  // The open chapter retries every 5 seconds, so allow for one retry.
  await expect(saveState(page)).toHaveText("Saved", { timeout: 15_000 });
  expect(await serverChapter(request, chapter.chapterId)).toMatchObject({
    content: "It was a dark night. Written on the train.",
    version: 2,
  });
});

test("leaves a chapter open in one tab for that tab to save when another tab opens the shelf", async ({ context, request }) => {
  const chapter = await newChapter(request, "It was a dark night.");
  const first = await context.newPage();
  await openChapter(first, chapter);

  // The first tab's saves don't reach the server yet, so its draft waits on this device.
  await first.route(`**/api/chapters/${chapter.chapterId}`, (route) =>
    route.request().method() === "PUT" ? route.abort() : route.fallback());
  await typeAtEnd(first, " Written in the first tab.");
  await expect(saveState(first)).toHaveText("Offline, kept on this device");

  // A second tab on the same device opens the shelf, which sends drafts from chapters that aren't open.
  const second = await context.newPage();
  await second.goto("/");
  await expect(second.getByRole("heading", { name: "Lantern" })).toBeVisible();
  await second.waitForLoadState("networkidle");
  expect(await serverChapter(request, chapter.chapterId)).toMatchObject({ content: "It was a dark night.", version: 1 });

  // The tab with the chapter open saves its own writing, once.
  await first.unrouteAll();
  await expect(saveState(first)).toHaveText("Saved", { timeout: 15_000 });
  await expect(first.getByRole("alert")).toHaveCount(0);
  expect(await serverChapter(request, chapter.chapterId)).toMatchObject({
    content: "It was a dark night. Written in the first tab.",
    version: 2,
  });
});

test("asks which version to keep when another device saved first", async ({ browser, request }) => {
  const chapter = await newChapter(request, "It was a dark night.");
  // Two devices: separate browser contexts, so each has its own local drafts.
  const desk = await (await browser.newContext()).newPage();
  const laptop = await (await browser.newContext()).newPage();
  await openChapter(desk, chapter);
  await openChapter(laptop, chapter);

  await typeAtEnd(desk, " From the desk.");
  await expect(saveState(desk)).toHaveText("Saved");
  await typeAtEnd(laptop, " From the laptop.");

  await expect(laptop.getByRole("alert")).toContainText("This chapter was saved somewhere else");
  await expect(saveState(laptop)).toHaveText("Choose a version");
  // Nothing was overwritten while the laptop waits for a choice.
  expect((await serverChapter(request, chapter.chapterId)).content).toBe("It was a dark night. From the desk.");

  await laptop.getByRole("button", { name: "Keep what's on this screen" }).click();
  await expect(saveState(laptop)).toHaveText("Saved");
  expect((await serverChapter(request, chapter.chapterId)).content).toBe("It was a dark night. From the laptop.");

  // The desk's version went into History rather than being lost.
  expect(await historyTexts(request, chapter.chapterId)).toContain("It was a dark night. From the desk.");
});

test("picks up a change saved on another device, downloading the text only when it changed", async ({ page, request }) => {
  const chapter = await newChapter(request, "It was a quiet night.");
  const editor = await openChapter(page, chapter);
  const textPath = `/api/chapters/${chapter.chapterId}`;
  const seen: string[] = [];
  page.on("request", (r) => {
    const path = new URL(r.url()).pathname;
    if (path === textPath || path === `${textPath}/version`) seen.push(path);
  });
  // The editor checks on focus as well as every 30 seconds; nothing has changed yet.
  // Wait for the answer, not just the request: a focus while a check is still
  // running is ignored, so the next focus must come after this one finishes.
  const checked = page.waitForResponse((r) => new URL(r.url()).pathname === `${textPath}/version`);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await checked;
  expect(seen.filter((p) => p.endsWith("/version"))).toHaveLength(1);
  expect(seen).not.toContain(textPath);

  // Another device saves a new version. The first check may still be settling
  // when the focus arrives, so focus again until the editor picks it up.
  const saved = await request.put(`${API}${textPath}`, { data: { content: "It was a stormy night.", baseVersion: 1 } });
  expect(saved.ok()).toBe(true);
  await expect(async () => {
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(editor.locator(".cm-line")).toHaveText(["It was a stormy night."], { timeout: 1_000 });
  }).toPass({ timeout: 10_000 });
  // However many checks that took, the text itself was downloaded once.
  expect(seen.filter((p) => p === textPath)).toHaveLength(1);
  await expect(saveState(page)).toHaveText("Saved");
});

test("fades the top bar while typing and keeps writing tools in a Tools menu", async ({ page, request }) => {
  const chapter = await newChapter(request, "It was a dark night.");
  await openChapter(page, chapter);
  const bar = page.locator(".desk-bar");

  await typeAtEnd(page, " The rain came down.");
  await expect(bar).toHaveClass(/is-quiet/);
  await expect(bar).toHaveCSS("opacity", "0");

  await bar.hover();
  await expect(bar).toHaveCSS("opacity", "1");

  await page.getByText("Tools", { exact: true }).click();
  await expect(page.getByRole("button", { name: "History" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Read aloud" })).toBeVisible();
  await page.getByText("More", { exact: true }).click();
  await expect(page.getByRole("button", { name: "History" })).toBeHidden();
  await expect(page.getByRole("button", { name: "Export" })).toBeVisible();
});

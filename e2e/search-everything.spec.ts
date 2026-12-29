// Search across a novel's planning as well as its chapters (docs/design/search-everything.md, step 2).
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, newChapter, openChapter, unique, type Chapter } from "./lantern";

const panel = (page: Page) => page.getByRole("region", { name: "Search and replace across the whole book" });
const group = (page: Page, name: string) => panel(page).getByRole("region", { name, exact: true });
const status = (page: Page) => panel(page).locator(".search-status").first();
const openSearch = (page: Page) => page.locator(".desk-actions").getByRole("button", { name: "Search", exact: true }).click();

async function search(page: Page, term: string) {
  await openSearch(page);
  await panel(page).getByLabel("Find a word or phrase").fill(term);
  await panel(page).getByRole("button", { name: "Search", exact: true }).click();
}

async function send(request: APIRequestContext, method: "post" | "patch" | "put", path: string, data: object) {
  const response = await request[method](`${API}/api/${path}`, { data });
  expect(response.ok(), `${method} ${path}: ${response.status()} ${await response.text()}`).toBe(true);
  return response.json();
}

/** A novel with "brass key" in each kind of thing Search covers, and other things around them. */
async function fullNovel(request: APIRequestContext): Promise<Chapter & { second: string }> {
  const novel = await newChapter(request, "Mara found the brass key.\n\nThe harbour was dark.");
  const at = `projects/${novel.projectId}`;
  const { id: second } = await send(request, "post", `${at}/chapters`, { title: "The storm" });
  await send(request, "put", `chapters/${second}`, { content: "Rain fell on the quay.\n\nThe wind rose.", baseVersion: 0 });
  await send(request, "patch", `chapters/${second}`, { synopsis: "Mara loses the brass key." });
  const scene = await send(request, "post", `${at}/scenes`, { chapterId: second });
  await send(request, "patch", `scenes/${scene.id}`, { title: "On the quay", summary: "She drops the brass key." });
  await send(request, "post", `chapters/${second}/notes`, { quote: "The wind rose.", prefix: "", suffix: "", body: "Has she still got the brass key?" });
  const share = await send(request, "post", `${at}/shares`, { label: "Beta readers" });
  await send(request, "post", `share/${share.token}/comments`, { chapterId: second, displayName: "Kit", body: "I forgot about the brass key." });
  const mara = await send(request, "post", `${at}/bible`, { name: "Mara", kind: "character" });
  await send(request, "patch", `bible/${mara.id}`, { body: "Wears the brass key on a cord." });
  const title = `Series ${unique()}`;
  const series = (await send(request, "post", "series", { title })).find((s: { title: string }) => s.title === title);
  await send(request, "put", `${at}/series`, { series_id: series.id });
  await send(request, "post", `series/${series.id}/entries`, { name: "The brass key", kind: "item" });
  await send(request, "post", `${at}/threads`, { name: "The brass key's owner" });
  await send(request, "post", `${at}/cuts`, { id: crypto.randomUUID(), chapterId: second, body: "One.\n\nTwo.\n\nThree.\n\nFour.\n\nFive, and the brass key." });
  await send(request, "post", `${at}/cuts`, { id: crypto.randomUUID(), chapterId: second, body: "Something else entirely." });
  await send(request, "post", `${at}/letters`, { kind: "query", name: "Query letter" });
  await send(request, "post", `${at}/letters`, { kind: "other", name: "Brass key pitch" });
  await send(request, "post", `${at}/tasks`, { title: "Check the brass key", notes: "", due_date: null, priority: "normal", chapter_id: null, scene_id: null });
  return { ...novel, second };
}

test("finds a word in every group and opens each result where it is", async ({ page, request }) => {
  test.slow(); // eleven round trips
  const novel = await fullNovel(request);
  await openChapter(page, novel);
  await search(page, "brass key");
  await expect(status(page)).toHaveText("1 match in chapters and 10 other results.");
  for (const heading of ["Chapters (1)", "Synopses (1)", "Scene cards (1)", "Notes (2)", "Story Guide (2)", "Threads (1)", "Cuts (1)", "Letters (1)", "To-do (1)"]) {
    await expect(panel(page).getByRole("button", { name: heading })).toBeVisible();
  }
  await expect(panel(page).locator(".search-result mark")).toHaveCount(11);

  /** Open a result, look at what opened, and come back to the same results. */
  const visit = async (name: string, n: number, look: () => Promise<void>) => {
    const result = group(page, name).locator(".search-result").nth(n);
    await result.click();
    await look();
    await openSearch(page);
    await expect(panel(page).getByLabel("Find a word or phrase")).toHaveValue("brass key");
    await expect(result).toBeFocused();
    await expect(result).toBeInViewport();
  };

  await visit("Chapters", 0, async () => {
    await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toContain("brass key");
  });
  await visit("Synopses", 0, async () => {
    const card = page.getByRole("region", { name: "Corkboard" }).locator(".card.is-found");
    await expect(card).toContainText("Mara loses the brass key.");
    await expect(card.getByRole("button", { name: "Edit synopsis of The storm" })).toBeFocused();
  });
  await visit("Scene cards", 0, async () => {
    await expect(page.locator(".scene-card.scene-selected")).toContainText("She drops the brass key.");
  });
  await visit("Notes", 0, async () => {
    const notes = page.getByRole("complementary", { name: "Notes for The storm" });
    await expect(notes.locator(".margin-note.is-selected")).toContainText("Has she still got the brass key?");
    await expect(page.locator(".cm-content")).toContainText("Rain fell on the quay.");
  });
  // Share opens over Search, so closing it is coming back.
  await group(page, "Notes").locator(".search-result").nth(1).click();
  const share = page.getByRole("dialog");
  await expect(share.locator(".share-comment.is-found")).toContainText("I forgot about the brass key.");
  await expect(share.locator(".share-comment.is-found")).toBeInViewport();
  await share.getByRole("button", { name: "Close", exact: true }).click();
  await expect(panel(page)).toBeVisible();

  await visit("Story Guide", 0, async () => {
    await expect(page.getByRole("region", { name: "Story Guide" }).locator(".bible-item.is-selected")).toContainText("Mara");
  });
  await visit("Story Guide", 1, async () => {
    await expect(page.getByRole("region", { name: "Story Guide" }).locator(".bible-item.is-selected")).toContainText("The brass key");
  });
  await visit("Threads", 0, async () => {
    await expect(page.getByRole("region", { name: "Scenes by thread" }).locator(".thread-list .is-found")).toContainText("The brass key's owner");
  });
  await visit("Cuts", 0, async () => {
    const cuts = page.getByRole("complementary", { name: "Cuts", exact: true });
    await expect(cuts.getByLabel("Find in cuts")).toHaveValue("brass key");
    await expect(cuts.locator(".cut")).toHaveCount(1);
    await expect(cuts.locator(".cut-text")).toContainText("Five, and the brass key.");
  });
  await visit("Letters", 0, async () => {
    await expect(page.locator(".letter-items .is-selected")).toContainText("Brass key pitch");
  });
  await visit("To-do", 0, async () => {
    await expect(page.locator(".task-list li.is-found")).toContainText("Check the brass key");
  });
});

test("opens a relationship at one of its entries", async ({ page, request }) => {
  const novel = await newChapter(request, "Text.");
  const at = `projects/${novel.projectId}`;
  const mara = await send(request, "post", `${at}/bible`, { name: "Mara", kind: "character" });
  const tom = await send(request, "post", `${at}/bible`, { name: "Tom", kind: "character" });
  await send(request, "post", `${at}/relationships`, { from: mara.id, to: tom.id, label: "owes a debt to" });
  await openChapter(page, novel);
  await search(page, "debt");
  await expect(status(page)).toHaveText("1 result.");
  await group(page, "Story Guide").getByRole("button", { name: /Mara and Tom/ }).click();
  await expect(page.getByRole("region", { name: "Story Guide" }).locator(".bible-item.is-selected")).toContainText("Mara");
});

test("looks only where it's told, remembers that, and folds a group away", async ({ page, request }) => {
  const novel = await fullNovel(request);
  await openChapter(page, novel);
  await openSearch(page);
  await panel(page).getByRole("button", { name: "Chapters only" }).click();
  let asked = 0;
  await page.route("**/api/projects/*/search?*", (route) => { asked++; return route.fallback(); });
  await search(page, "brass key");
  await expect(status(page)).toHaveText("1 match.");
  expect(asked).toBe(0);

  await panel(page).getByRole("checkbox", { name: "Threads" }).check();
  await expect(group(page, "Threads")).toBeVisible();
  await expect(group(page, "Cuts")).toHaveCount(0);
  await panel(page).getByRole("button", { name: "Threads (1)" }).click();
  await expect(group(page, "Threads").locator(".search-result")).toHaveCount(0);

  await page.reload();
  await openSearch(page);
  await expect(panel(page).getByLabel("Find a word or phrase")).toHaveValue("");
  await expect(panel(page).getByRole("checkbox", { checked: true })).toHaveCount(2);

  await search(page, "quay");
  await expect(panel(page).getByText("Nothing in Threads.")).toBeVisible();
});

test("searches the chapters offline or when the rest fails, and says what's missing", async ({ page, context, request }) => {
  const novel = await fullNovel(request);
  await openChapter(page, novel);
  await search(page, "brass key");
  await expect(status(page)).toHaveText("1 match in chapters and 10 other results.");

  await page.route("**/api/projects/*/search?*", (route) => route.fulfill({ status: 503, json: { error: "Search again." } }));
  await panel(page).getByRole("button", { name: "Search", exact: true }).click();
  await expect(status(page)).toHaveText("1 match.");
  await expect(panel(page).getByRole("alert")).toHaveText("Search again.");
  await page.unroute("**/api/projects/*/search?*");

  await context.setOffline(true);
  try {
    await panel(page).getByRole("button", { name: "Search", exact: true }).click();
    await expect(status(page)).toHaveText("1 match.");
    await expect(panel(page).getByRole("alert")).toHaveText("Cards, notes and the Story Guide need a connection to search.");
  } finally {
    await context.setOffline(false);
  }
});

test("says so when a passage it found has since been rewritten", async ({ page, request }) => {
  const novel = await newChapter(request, "Mara found the brass key.");
  await openChapter(page, novel);
  await search(page, "brass key");
  await group(page, "Chapters").locator(".search-result").click();
  await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toContain("brass key");
  await page.keyboard.type("Nothing here now.");
  await openSearch(page);
  await group(page, "Chapters").locator(".search-result").click();
  await expect(page.locator(".cuts-notice")).toContainText("That passage has changed since you searched.", { timeout: 10_000 });
});

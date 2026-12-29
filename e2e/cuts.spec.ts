// Setting a passage aside and putting it back (docs/design/cuts.md, step 3).
import { expect, test, type APIRequestContext, type Page, type Route } from "@playwright/test";
import type { Cut, ProjectAnalytics } from "../shared/types";
import { API, newChapter, openChapter, saveState, serverChapter, typeAtEnd, type Chapter } from "./lantern";

const TEXT = "The harbour was dark.\n\nA gull cried twice.\n\nMara waited.";
const PASSAGE = "A gull cried twice.";
const WITHOUT = "The harbour was dark.\n\n\n\nMara waited.";

const panel = (page: Page) => page.getByRole("complementary", { name: "Cuts", exact: true });
const notice = (page: Page) => page.locator(".cuts-notice");
const isPost = (route: Route) => route.request().method() === "POST";

async function chooseTool(page: Page, name: string, menu = "Tools") {
  await page.locator(".desk-more > summary", { hasText: menu }).click();
  await page.locator(".desk-more-menu").getByRole("button", { name, exact: true }).click();
}

/** Select the whole of line `n` (from 0) by keyboard, without its line break. */
async function selectLine(page: Page, n: number) {
  await page.locator(".cm-content").focus();
  await page.keyboard.press("ControlOrMeta+Home");
  for (let i = 0; i < n; i++) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
}

const cutsOf = async (request: APIRequestContext, { projectId }: Chapter): Promise<Cut[]> =>
  (await request.get(`${API}/api/projects/${projectId}/cuts`)).json();

/** Today's net and revised words in this novel. The day's total covers every novel, which other tests write in. */
async function wordsToday(request: APIRequestContext, { projectId }: Chapter) {
  const analytics: ProjectAnalytics = await (await request.get(`${API}/api/projects/${projectId}/analytics?range=30`)).json();
  return { words: analytics.period_words, revised: analytics.period_revised };
}

async function addChapter(request: APIRequestContext, chapter: Chapter, title: string, content: string): Promise<Chapter> {
  const { id } = await (await request.post(`${API}/api/projects/${chapter.projectId}/chapters`, { data: { title } })).json();
  expect((await request.put(`${API}/api/chapters/${id}`, { data: { content, baseVersion: 0 } })).ok()).toBe(true);
  return { projectId: chapter.projectId, chapterId: id };
}

/** Hold the request that stores a cut until `release` is called. */
async function holdCut(page: Page) {
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/projects/*/cuts", async (route) => {
    if (isPost(route)) await held;
    await route.fallback();
  });
  return { sent: page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith("/cuts")), release: () => release() };
}

test("sets a passage aside, keeps it through a reload and puts it back in another chapter, adding nothing to today's words", async ({ page, request }) => {
  const chapter = await newChapter(request, TEXT);
  const other = await addChapter(request, chapter, "The return", "Morning came.");
  const before = await wordsToday(request, chapter);
  const editor = await openChapter(page, chapter);

  await selectLine(page, 2);
  await chooseTool(page, "Set aside");
  await expect(notice(page)).toContainText("Set aside. It's in Cuts.");
  await expect(editor.locator(".cm-line")).toHaveText(WITHOUT.split("\n"));
  await expect.poll(async () => (await serverChapter(request, chapter.chapterId)).content).toBe(WITHOUT);
  expect(await wordsToday(request, chapter)).toEqual(before);

  await page.reload();
  await expect(saveState(page)).toHaveText("Saved");
  await chooseTool(page, "Cuts");
  await expect(panel(page).locator(".cut-text")).toHaveText(PASSAGE);
  await expect(panel(page).locator(".cut")).toContainText("4 words");

  // The panel covers the whole novel, so it stays open with another chapter.
  await page.locator(".chapter-open").filter({ hasText: "The return" }).click();
  await expect(page.locator(".page-title")).toHaveText("The return");
  await expect(saveState(page)).toHaveText("Saved");
  // With text selected it goes after the selection.
  await selectLine(page, 0);
  await panel(page).getByRole("button", { name: "Put back here" }).click();
  await expect(editor.locator(".cm-line")).toHaveText([`Morning came.${PASSAGE}`]);
  await expect.poll(async () => (await serverChapter(request, other.chapterId)).content).toBe(`Morning came.${PASSAGE}`);
  expect(await wordsToday(request, chapter)).toEqual(before);

  await expect(panel(page).getByText("Put back (1)")).toBeVisible();
  await expect(panel(page).locator(".cut-text")).toBeHidden();
  await panel(page).getByText("Put back (1)").click();
  await expect(panel(page).locator(".cut-text")).toHaveText(PASSAGE);
  expect(await cutsOf(request, chapter)).toEqual([expect.objectContaining({ body: PASSAGE, put_back_at: expect.any(String) })]);
});

test("sets a passage aside in a chapter saved with Windows line endings", async ({ page, request }) => {
  const chapter = await newChapter(request, TEXT.replaceAll("\n", "\r\n"));
  await openChapter(page, chapter);
  await selectLine(page, 2);
  await chooseTool(page, "Set aside");
  await expect(page.locator(".cm-content")).not.toContainText(PASSAGE);
  await expect(saveState(page)).toHaveText("Saved");
  expect((await serverChapter(request, chapter.chapterId)).content).toBe(WITHOUT);
  expect((await cutsOf(request, chapter)).map((cut) => cut.body)).toEqual([PASSAGE]);
});

test("Undo in the message takes back only the move, and goes away after more typing", async ({ page, request }) => {
  const chapter = await newChapter(request, TEXT);
  const editor = await openChapter(page, chapter);
  await typeAtEnd(page, " Still.");
  const written = `${TEXT} Still.`;
  await expect.poll(async () => (await serverChapter(request, chapter.chapterId)).content).toBe(written);
  const before = await wordsToday(request, chapter);
  await selectLine(page, 2);
  await page.keyboard.press("ControlOrMeta+Alt+a");
  await notice(page).getByRole("button", { name: "Undo" }).click();
  await expect(editor.locator(".cm-line")).toHaveText(written.split("\n"));
  await expect(notice(page)).toContainText("There's still a copy in Cuts.");
  await expect(notice(page).getByRole("button", { name: "Undo" })).toHaveCount(0);
  await expect(saveState(page)).toHaveText("Saved");
  expect((await serverChapter(request, chapter.chapterId)).content).toBe(written);
  expect(await wordsToday(request, chapter)).toEqual(before);

  await selectLine(page, 2);
  await page.keyboard.press("ControlOrMeta+Alt+a");
  await expect(notice(page).getByRole("button", { name: "Undo" })).toBeVisible();
  await page.keyboard.type("So.");
  await expect(notice(page).getByRole("button", { name: "Undo" })).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(editor.locator(".cm-line")).toHaveText(`${WITHOUT} Still.`.split("\n"));
});

test("a failed request leaves the chapter untouched, and trying again after a lost answer makes one cut", async ({ page, request }) => {
  const chapter = await newChapter(request, TEXT);
  const editor = await openChapter(page, chapter);
  let answer: "refuse" | "lose" | "pass" = "refuse";
  await page.route("**/api/projects/*/cuts", async (route) => {
    if (!isPost(route) || answer === "pass") return route.fallback();
    if (answer === "refuse") return route.fulfill({ status: 409, json: { error: "This novel has 2,000 cuts, the most it can hold. Delete some and try again.", code: "cuts_full" } });
    await route.fetch(); // it lands, but the page never hears
    await route.abort();
  });

  await selectLine(page, 2);
  await page.keyboard.press("ControlOrMeta+Alt+a");
  await expect(notice(page)).toContainText("Delete some and try again.");
  answer = "lose";
  await page.keyboard.press("ControlOrMeta+Alt+a");
  await expect(notice(page)).toContainText("Setting a passage aside needs a connection. Reconnect and try again.");
  await expect(editor.locator(".cm-line")).toHaveText(TEXT.split("\n"));
  expect(await serverChapter(request, chapter.chapterId)).toMatchObject({ content: TEXT, version: 1 });

  answer = "pass";
  await page.keyboard.press("ControlOrMeta+Alt+a");
  await expect(notice(page)).toContainText("Set aside.");
  await expect(editor.locator(".cm-line")).toHaveText(WITHOUT.split("\n"));
  expect(await cutsOf(request, chapter)).toHaveLength(1);
});

test("typing while the passage is being stored is kept, and an edited passage stays in the chapter", async ({ page, request }) => {
  const chapter = await newChapter(request, TEXT);
  const editor = await openChapter(page, chapter);

  let held = await holdCut(page);
  await selectLine(page, 2);
  await page.keyboard.press("ControlOrMeta+Alt+a");
  await held.sent;
  await typeAtEnd(page, " She was cold.");
  await expect(editor.locator(".cm-line")).toHaveText(`${TEXT} She was cold.`.split("\n"));
  held.release();
  await expect(editor.locator(".cm-line")).toHaveText(`${WITHOUT} She was cold.`.split("\n"));
  await expect(notice(page)).toContainText("Set aside.");
  await page.unrouteAll();

  held = await holdCut(page);
  await selectLine(page, 0);
  await page.keyboard.press("ControlOrMeta+Alt+a");
  await held.sent;
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.type("er");
  held.release();
  await expect(notice(page)).toContainText("The passage changed while it was being set aside, so it's still in the chapter. Try again.");
  await expect(editor.locator(".cm-line").first()).toHaveText("The harbour was darker.");
  expect((await cutsOf(request, chapter)).map((c) => c.body)).toEqual([PASSAGE]);
});

test("closing the chapter while the passage is being stored takes nothing out", async ({ page, request }) => {
  const chapter = await newChapter(request, TEXT);
  await addChapter(request, chapter, "The return", "Morning came.");
  await openChapter(page, chapter);
  const held = await holdCut(page);
  await selectLine(page, 2);
  await page.keyboard.press("ControlOrMeta+Alt+a");
  await held.sent;
  await page.locator(".chapter-open").filter({ hasText: "The return" }).click();
  await expect(page.locator(".page-title")).toHaveText("The return");
  held.release();
  await expect(notice(page)).toContainText("so it's still in the chapter.");
  expect(await cutsOf(request, chapter)).toEqual([]);
  expect(await serverChapter(request, chapter.chapterId)).toMatchObject({ content: TEXT, version: 1 });
});

test("says what's needed with nothing selected and offline", async ({ page, request, context }) => {
  const chapter = await newChapter(request, TEXT);
  const editor = await openChapter(page, chapter);
  await chooseTool(page, "Set aside");
  await expect(notice(page)).toContainText("Select a passage in the chapter, then choose Set aside.");
  await chooseTool(page, "Cuts");
  await expect(panel(page)).toContainText("Nothing set aside yet.");

  await context.setOffline(true);
  await selectLine(page, 2);
  await page.keyboard.press("ControlOrMeta+Alt+a");
  await expect(notice(page)).toContainText("Setting a passage aside needs a connection. Reconnect and try again.");
  await expect(panel(page)).toContainText("Cuts need a connection.");
  await expect(editor.locator(".cm-line")).toHaveText(TEXT.split("\n"));
  await context.setOffline(false);
  await selectLine(page, 2);
  await page.keyboard.press("ControlOrMeta+Alt+a");
  await expect(panel(page).locator(".cut-text")).toHaveText(PASSAGE);
});

test("the panel works by keyboard", async ({ page, request }) => {
  const chapter = await newChapter(request, TEXT);
  const editor = await openChapter(page, chapter);
  const long = "One.\nTwo.\nThree.\nFour.\nFive.";
  for (const body of [long, "The storm broke."]) {
    const made = await request.post(`${API}/api/projects/${chapter.projectId}/cuts`, { data: { id: crypto.randomUUID(), chapterId: chapter.chapterId, body } });
    expect(made.status()).toBe(201);
  }
  await editor.focus();
  await page.keyboard.press("ControlOrMeta+End");
  await page.locator(".desk-more > summary", { hasText: "Tools" }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Cuts", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(panel(page)).toBeFocused();
  await expect(panel(page).locator(".cut")).toHaveCount(2);

  // Close, Find, then the first cut's note and buttons.
  await page.keyboard.press("Tab");
  await expect(panel(page).getByRole("button", { name: "Close cuts" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(panel(page).getByLabel("Find in cuts")).toBeFocused();
  await page.keyboard.type("FOUR");
  await expect(panel(page).locator(".cut")).toHaveCount(1);
  await expect(panel(page).locator(".cut-text")).not.toContainText("Five.");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(panel(page).locator(".cut-text")).toContainText("Five.");
  await page.keyboard.press("Tab");
  await page.keyboard.type("For the ending");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await cutsOf(request, chapter)).map((c) => c.note).sort()).toEqual(["", "For the ending"]);
  await page.keyboard.press("Tab");
  await expect(panel(page).getByRole("button", { name: "Put back here" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(editor.locator(".cm-line")).toHaveText((TEXT + long).split("\n"));
  await expect(editor).toBeFocused();

  // Delete asks first.
  await panel(page).getByLabel("Find in cuts").fill("storm");
  const remove = panel(page).getByRole("button", { name: "Delete" });
  page.once("dialog", (dialog) => void dialog.dismiss());
  await remove.press("Enter");
  await expect(panel(page).locator(".cut")).toHaveCount(1);
  let asked = "";
  page.once("dialog", (dialog) => { asked = dialog.message(); void dialog.accept(); });
  await remove.press("Enter");
  await expect(panel(page).locator(".cut")).toHaveCount(0);
  expect(asked).toBe("Delete this cut for good? It can't be brought back from Lantern.");
  expect((await cutsOf(request, chapter)).map((c) => c.body)).toEqual([long]);
  await expect(panel(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
  await expect(page.locator(".desk-more > summary", { hasText: "Tools" })).toBeFocused();
});

test("Copy copies the whole cut", async ({ page, request, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const chapter = await newChapter(request, TEXT);
  await openChapter(page, chapter);
  await selectLine(page, 2);
  await page.keyboard.press("ControlOrMeta+Alt+a");
  await expect(notice(page)).toContainText("Set aside.");
  await chooseTool(page, "Cuts");
  await panel(page).getByRole("button", { name: "Copy" }).click();
  await expect(panel(page).getByRole("button", { name: "Copied" })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(PASSAGE);
});

test("nothing can be put back until a version is chosen", async ({ page, request }) => {
  const chapter = await newChapter(request, TEXT);
  const editor = await openChapter(page, chapter);
  await selectLine(page, 2);
  await page.keyboard.press("ControlOrMeta+Alt+a");
  await expect.poll(async () => (await serverChapter(request, chapter.chapterId)).content).toBe(WITHOUT);
  await expect(saveState(page)).toHaveText("Saved");
  await chooseTool(page, "Cuts");
  const putBack = panel(page).getByRole("button", { name: "Put back here" });
  await expect(putBack).toBeEnabled();

  const { version } = await serverChapter(request, chapter.chapterId);
  expect((await request.put(`${API}/api/chapters/${chapter.chapterId}`, { data: { content: "Another device.", baseVersion: version } })).ok()).toBe(true);
  await typeAtEnd(page, " Mine.");
  await expect(saveState(page)).toHaveText("Choose a version");
  await expect(putBack).toBeDisabled();
  await expect(panel(page)).toContainText("Choose a version of this chapter before putting a cut back.");
  await expect(editor.locator(".cm-line")).toHaveText(`${WITHOUT} Mine.`.split("\n"));
});

test("a margin note loses its place with the passage and finds it again when it's put back", async ({ page, request }) => {
  const chapter = await newChapter(request, TEXT);
  const from = TEXT.indexOf(PASSAGE);
  const note = await request.post(`${API}/api/chapters/${chapter.chapterId}/notes`, {
    data: { quote: PASSAGE, prefix: TEXT.slice(0, from).slice(-32), suffix: TEXT.slice(from + PASSAGE.length).slice(0, 32), body: "Two gulls?" },
  });
  expect(note.ok()).toBe(true);
  await openChapter(page, chapter);
  const highlight = page.locator(".cm-note-highlight");
  await expect(highlight).toHaveText(PASSAGE);

  await selectLine(page, 2);
  await page.keyboard.press("ControlOrMeta+Alt+a");
  await expect(highlight).toHaveCount(0);
  await chooseTool(page, "Notes");
  const notes = page.getByRole("complementary", { name: /^Notes for / });
  await expect(notes.getByText("Passage not found")).toBeVisible();

  await chooseTool(page, "Cuts");
  await panel(page).getByRole("button", { name: "Put back here" }).click();
  await expect(highlight).toHaveText(PASSAGE);
  await chooseTool(page, "Notes");
  await expect(notes.getByRole("button", { name: "Jump to passage" })).toBeEnabled();
  await expect(notes.getByText("Passage not found")).toHaveCount(0);
});

test("a scene card whose passage is set aside ends up as it does when the passage is deleted", async ({ page, request }) => {
  const scenes = "Dusk fell.\n\n***\n\nThe storm broke.\n\n***\n\nMorning came.";
  const after = scenes.replace("The storm broke.", "");
  const outcome = async (takeOut: () => Promise<void>) => {
    const chapter = await newChapter(request, scenes);
    const url = `${API}/api/projects/${chapter.projectId}/scenes`;
    const card = await (await request.post(url, { data: { chapterId: chapter.chapterId } })).json();
    expect((await request.patch(`${API}/api/scenes/${card.id}`, { data: { title: "The storm", link: { passage_index: 1 } } })).ok()).toBe(true);
    await openChapter(page, chapter);
    await expect(page.locator(".cm-scene-label").getByText("The storm")).toBeVisible();
    await selectLine(page, 4);
    await takeOut();
    await expect.poll(async () => (await serverChapter(request, chapter.chapterId)).content).toBe(after);
    const [scene] = (await (await request.get(url)).json()).scenes;
    return { title: scene.title, inChapter: scene.chapter_id === chapter.chapterId, passage: scene.passage_index };
  };
  const deleted = await outcome(() => page.keyboard.press("Delete"));
  expect(deleted).toMatchObject({ title: "The storm", passage: null });
  expect(await outcome(() => page.keyboard.press("ControlOrMeta+Alt+a"))).toEqual(deleted);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("setting aside and putting back wait for Edit", async ({ page, request }) => {
    const chapter = await newChapter(request, TEXT);
    const editor = await openChapter(page, chapter);
    const edit = page.locator(".desk-bar").getByRole("button", { name: "Edit", exact: true });
    await page.locator(".desk-more > summary", { hasText: "More" }).click();
    await expect(page.locator(".desk-more-menu").getByRole("button", { name: "Set aside" })).toBeDisabled();
    await page.keyboard.press("Escape");

    await edit.click();
    await selectLine(page, 2);
    await chooseTool(page, "Set aside", "More");
    await expect(notice(page).getByRole("button", { name: "Undo" })).toBeVisible();
    await expect(editor.locator(".cm-line")).toHaveText(WITHOUT.split("\n"));
    await page.locator(".desk-bar").getByRole("button", { name: "Done", exact: true }).click();
    await chooseTool(page, "Cuts", "More");
    await expect(panel(page).getByRole("button", { name: "Put back here" })).toBeDisabled();
    await expect(panel(page)).toContainText("You're reading. Choose Edit");

    // Edit closes the panel; putting back closes it too, so the text shows.
    await edit.click();
    await expect(panel(page)).toHaveCount(0);
    await chooseTool(page, "Cuts", "More");
    await panel(page).getByRole("button", { name: "Put back here" }).click();
    await expect(panel(page)).toHaveCount(0);
    await expect(editor.locator(".cm-line")).toHaveText(TEXT.split("\n"));
  });
});

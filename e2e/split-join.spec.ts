// Splitting a chapter and joining it to the next (docs/design/split-join-chapters.md, step 3).
import { expect, test, type APIRequestContext, type Page, type Route } from "@playwright/test";
import type { DeletedChapter, Note, ProjectAnalytics, ProjectDetail, SceneListing } from "../shared/types";
import { connectClient } from "./connector";
import { API, historyTexts, newChapter, openChapter, saveState, serverChapter, typeAtEnd, type Chapter } from "./lantern";

const FIRST = "The harbour was dark.\n\nA gull cried twice.";
const SECOND = "Mara waited by the ferry.\n\nNobody came.";
const TEXT = `${FIRST}\n\n${SECOND}`;

const dialog = (page: Page) => page.locator("dialog.split-join");
const notice = (page: Page) => page.locator(".cuts-notice");
const lines = (page: Page) => page.locator(".cm-content .cm-line");
const pageTitle = (page: Page) => page.locator(".page-title");
const chapterTitles = (page: Page) => page.locator(".chapters .chapter-title");

async function chooseTool(page: Page, name: string, menu = "Tools") {
  await page.locator(".desk-more > summary", { hasText: menu }).click();
  await page.locator(".desk-more-menu").getByRole("button", { name, exact: true }).click();
}

/** Choose from the View menu, as at this window size. */
async function chooseView(page: Page, name: string) {
  await page.locator(".view-menu > summary").click();
  await page.locator(".view-menu").getByRole("button", { name, exact: true }).click();
}

const actions = (page: Page, title: string) =>
  page.locator(".chapter-actions").filter({ has: page.locator(`summary[aria-label="Actions for ${title}"]`) });

async function chooseJoin(page: Page, title: string) {
  await actions(page, title).locator("summary").click();
  await actions(page, title).getByRole("button", { name: "Join to next chapter" }).click();
}

/** Put the caret at the start of line `n` (from 0). */
async function caretAt(page: Page, n: number) {
  await page.locator(".cm-content").focus();
  await page.keyboard.press("ControlOrMeta+Home");
  for (let i = 0; i < n; i++) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Home");
}

const detailOf = async (request: APIRequestContext, projectId: string): Promise<ProjectDetail> =>
  (await request.get(`${API}/api/projects/${projectId}`)).json();
const outlineOf = async (request: APIRequestContext, projectId: string) =>
  (await detailOf(request, projectId)).chapters.map((c) => c.title);
const notesOf = async (request: APIRequestContext, chapterId: string) =>
  ((await (await request.get(`${API}/api/chapters/${chapterId}/notes`)).json()) as Note[]).map((n) => n.body);
const cardsOf = async (request: APIRequestContext, projectId: string) =>
  ((await (await request.get(`${API}/api/projects/${projectId}/scenes`)).json()) as SceneListing).scenes
    .map((s) => [s.title, s.chapter_id, s.passage_index]);

/** Today's net and revised words in this novel. The day's total covers every novel, which other tests write in. */
async function wordsToday(request: APIRequestContext, projectId: string) {
  const analytics: ProjectAnalytics = await (await request.get(`${API}/api/projects/${projectId}/analytics?range=30`)).json();
  return { words: analytics.period_words, revised: analytics.period_revised };
}

async function addChapter(request: APIRequestContext, { projectId }: Chapter, title: string, content: string): Promise<Chapter> {
  const { id } = await (await request.post(`${API}/api/projects/${projectId}/chapters`, { data: { title } })).json();
  if (content) expect((await request.put(`${API}/api/chapters/${id}`, { data: { content, baseVersion: 0 } })).ok()).toBe(true);
  return { projectId, chapterId: id };
}

async function addNote(request: APIRequestContext, chapterId: string, quote: string, body: string) {
  const added = await request.post(`${API}/api/chapters/${chapterId}/notes`, { data: { body, quote, prefix: "", suffix: "" } });
  expect(added.ok()).toBe(true);
}

async function addCard(request: APIRequestContext, chapterId: string, title: string, passage: number) {
  const card = await (await request.post(`${API}/api/chapters/${chapterId}/scenes`, {})).json();
  expect((await request.patch(`${API}/api/scenes/${card.id}`, { data: { title } })).ok()).toBe(true);
  if (card.passage_index === passage) return;
  const linked = await request.patch(`${API}/api/scenes/${card.id}`, { data: { link: { passage_index: passage } } });
  expect(linked.ok()).toBe(true);
}

/** Lose the answer to the first `path` request: the Worker acts on it, but the page never hears. */
async function loseFirstAnswer(page: Page, path: string) {
  const bodies: unknown[] = [];
  await page.route(`**/api/chapters/*/${path}`, async (route: Route) => {
    bodies.push(route.request().postDataJSON());
    if (bodies.length > 1) return route.continue();
    await route.fetch();
    await route.abort();
  });
  return bodies;
}

test("splits at the caret with a card and a note on each side, then joins them again, adding nothing to today's words", async ({ page, request }) => {
  const start = `${FIRST}\n\n***\n\n${SECOND}`;
  const text = `${start} Not a soul.`;
  const chapter = await newChapter(request, start);
  await addCard(request, chapter.chapterId, "The harbour", 0);
  await addCard(request, chapter.chapterId, "The ferry", 1);
  await addNote(request, chapter.chapterId, "A gull cried twice.", "Too gloomy?");
  await addNote(request, chapter.chapterId, "Nobody came.", "Who?");
  const session = page.locator(".desk-status .session");

  await openChapter(page, chapter);
  // Written this session, on what becomes the second chapter's side.
  await typeAtEnd(page, " Not a soul.");
  await expect(saveState(page)).toHaveText("Saved");
  await expect(session).toHaveText("+3 this session");
  const before = await wordsToday(request, chapter.projectId);
  await caretAt(page, 6);
  await chooseTool(page, "Split chapter here");
  await expect(dialog(page)).toContainText("A gull cried twice.");
  await expect(dialog(page)).toContainText("Mara waited by the ferry.");
  await dialog(page).getByLabel("New chapter's title").fill("Low water");
  await dialog(page).getByRole("button", { name: "Split", exact: true }).click();

  await expect(notice(page)).toHaveText(/Split\. The rest is in “Low water”\./);
  await expect(pageTitle(page)).toHaveText("Low water");
  await expect(chapterTitles(page)).toHaveText(["Chapter 1", "Low water"]);
  await expect(lines(page)).toHaveText(`${SECOND} Not a soul.`.split("\n"));
  const split = await detailOf(request, chapter.projectId);
  const second = split.chapters[1].id;
  expect((await serverChapter(request, chapter.chapterId)).content.trimEnd()).toBe(FIRST);
  expect(await cardsOf(request, chapter.projectId)).toEqual([["The harbour", chapter.chapterId, 0], ["The ferry", second, 0]]);
  expect(await notesOf(request, chapter.chapterId)).toEqual(["Too gloomy?"]);
  expect(await notesOf(request, second)).toEqual(["Who?"]);
  expect(await historyTexts(request, chapter.chapterId)).toContain(text);
  expect(await wordsToday(request, chapter.projectId)).toEqual(before);
  await expect(session).toHaveText("+3 this session");

  // The scene plans are read again too.
  await chooseView(page, "Scenes");
  await expect(page.locator(".view-stage")).toContainText("The ferry");
  await chooseView(page, "Write");
  await expect(saveState(page)).toHaveText("Saved");

  await chooseJoin(page, "Chapter 1");
  await expect(dialog(page)).toContainText("“Low water” goes to Recently deleted, and its text, scene cards and notes go to the end of “Chapter 1”.");
  await expect(dialog(page).getByLabel("Scene break between them")).toBeChecked();
  await dialog(page).getByRole("button", { name: "Join", exact: true }).click();

  await expect(notice(page)).toHaveText(/Joined\. “Low water” is now at the end of “Chapter 1”\./);
  await expect(pageTitle(page)).toHaveText("Chapter 1");
  await expect(chapterTitles(page)).toHaveText(["Chapter 1"]);
  await expect(lines(page)).toHaveText(text.split("\n"));
  expect((await serverChapter(request, chapter.chapterId)).content.trimEnd()).toBe(text);
  expect(await cardsOf(request, chapter.projectId)).toEqual([["The harbour", chapter.chapterId, 0], ["The ferry", chapter.chapterId, 1]]);
  expect(await notesOf(request, chapter.chapterId)).toEqual(["Too gloomy?", "Who?"]);
  const trash: DeletedChapter[] = await (await request.get(`${API}/api/projects/${chapter.projectId}/trash`)).json();
  expect(trash.map((c) => c.title)).toEqual(["Low water"]);
  await expect(page.locator(".sidebar")).toContainText("Recently deleted");
  expect(await wordsToday(request, chapter.projectId)).toEqual(before);
  await expect(session).toHaveText("+3 this session");
});

test("keeps what's typed straight after a split and after a join, through a reload", async ({ page, request }) => {
  const chapter = await newChapter(request, TEXT);
  await openChapter(page, chapter);
  await caretAt(page, 4);
  await chooseTool(page, "Split chapter here");
  await dialog(page).getByLabel("New chapter's title").press("Enter");
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.locator(".cm-content")).toBeFocused();
  await page.keyboard.type("At dawn ");
  await expect(pageTitle(page)).toHaveText("Untitled chapter");
  await expect(lines(page).first()).toHaveText("At dawn Mara waited by the ferry.");
  await expect(saveState(page)).toHaveText("Saved");

  await page.reload();
  await expect(saveState(page)).toHaveText("Saved");
  await expect(lines(page)).toHaveText(`At dawn ${SECOND}`.split("\n"));
  // The first part, whose text from before the split was on this device, opens as it is now.
  await page.locator(".chapter-open").first().click();
  await expect(pageTitle(page)).toHaveText("Chapter 1");
  await expect(saveState(page)).toHaveText("Saved");
  await expect(lines(page).filter({ hasText: /\S/ })).toHaveText(["The harbour was dark.", "A gull cried twice."]);
  await typeAtEnd(page, " Then nothing.");
  // Unsaved: joining saves it first.
  await chooseJoin(page, "Chapter 1");
  await dialog(page).getByRole("button", { name: "Join", exact: true }).click();
  await expect(notice(page)).toContainText("Joined.");
  await expect(page.locator(".cm-content")).toBeFocused();
  await page.keyboard.type(" Rain.");
  await expect(saveState(page)).toHaveText("Saved");
  const joined = "The harbour was dark.\n\nA gull cried twice. Then nothing. Rain.\n\n***\n\nAt dawn Mara waited by the ferry.\n\nNobody came.";
  await expect.poll(async () => (await serverChapter(request, chapter.chapterId)).content).toBe(joined);

  await page.reload();
  await expect(saveState(page)).toHaveText("Saved");
  await expect(lines(page)).toHaveText(joined.split("\n"));
  await expect(page.locator(".conflict")).toHaveCount(0);
});

test("keeps the caret in the same words when the second chapter is the open one", async ({ page, request }) => {
  const chapter = await newChapter(request, FIRST);
  const second = await addChapter(request, chapter, "Low water", SECOND);
  await openChapter(page, second);
  await caretAt(page, 2);
  await chooseJoin(page, "Chapter 1");
  await dialog(page).getByLabel("Scene break between them").uncheck();
  await dialog(page).getByRole("button", { name: "Join", exact: true }).click();
  await expect(pageTitle(page)).toHaveText("Chapter 1");
  await expect(page.locator(".cm-content")).toBeFocused();
  await page.keyboard.type("But ");
  const joined = `${FIRST}\n\n${SECOND.replace("Nobody", "But Nobody")}`;
  await expect.poll(async () => (await serverChapter(request, chapter.chapterId)).content).toBe(joined);
});

test("saves unsaved writing before a split, and splits nothing if it can't", async ({ page, request }) => {
  const chapter = await newChapter(request, TEXT);
  await openChapter(page, chapter);
  let refuse = true;
  await page.route(`**/api/chapters/${chapter.chapterId}`, (route) =>
    refuse && route.request().method() === "PUT" ? route.fulfill({ status: 500, json: { error: "Storage is full." } }) : route.fallback());
  await caretAt(page, 4);
  await page.keyboard.type("Then ");
  await chooseTool(page, "Split chapter here");
  await expect(notice(page)).toContainText("Nothing was split. Your latest writing isn't saved yet. Try again once it says Saved.");
  await expect(dialog(page)).toHaveCount(0);
  expect(await outlineOf(request, chapter.projectId)).toEqual(["Chapter 1"]);

  refuse = false;
  await page.keyboard.press("End");
  await page.keyboard.type(" Late.");
  // The retry after a failed save can take a while.
  await expect(saveState(page)).toHaveText("Saved", { timeout: 15_000 });
  await page.keyboard.press("Home");
  await chooseTool(page, "Split chapter here");
  await dialog(page).getByRole("button", { name: "Split", exact: true }).click();
  await expect(notice(page)).toContainText("Split.");
  const [, second] = (await detailOf(request, chapter.projectId)).chapters;
  expect((await serverChapter(request, second.id)).content).toBe("Then Mara waited by the ferry. Late.\n\nNobody came.");
});

test("says a connection is needed, and changes nothing offline", async ({ page, request, context }) => {
  const chapter = await newChapter(request, TEXT);
  await addChapter(request, chapter, "Low water", "Morning came.");
  await openChapter(page, chapter);
  await caretAt(page, 4);
  // Lost with the dialog open.
  await chooseTool(page, "Split chapter here");
  await expect(dialog(page)).toBeVisible();
  await context.setOffline(true);
  await dialog(page).getByRole("button", { name: "Split", exact: true }).click();
  await expect(dialog(page).getByRole("alert")).toHaveText("Splitting a chapter needs a connection. Reconnect and try again.");
  await dialog(page).getByRole("button", { name: "Cancel" }).click();
  await expect(page.locator(".cm-content")).toBeFocused();

  await chooseTool(page, "Split chapter here");
  await expect(notice(page)).toContainText("Splitting a chapter needs a connection. Reconnect and try again.");
  await chooseJoin(page, "Chapter 1");
  await expect(notice(page)).toContainText("Joining chapters needs a connection. Reconnect and try again.");
  await expect(dialog(page)).toHaveCount(0);

  // Writing carries on, and saves once the connection is back.
  await typeAtEnd(page, " Still.");
  await context.setOffline(false);
  await expect.poll(async () => (await serverChapter(request, chapter.chapterId)).content, { timeout: 20_000 }).toBe(`${TEXT} Still.`);
  expect(await outlineOf(request, chapter.projectId)).toEqual(["Chapter 1", "Low water"]);
});

test("works both dialogs by keyboard", async ({ page, request }) => {
  const chapter = await newChapter(request, TEXT);
  await openChapter(page, chapter);
  await caretAt(page, 4);
  const openSplit = async () => {
    await page.locator(".desk-more > summary", { hasText: "Tools" }).focus();
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "Split chapter here" }).focus();
    await page.keyboard.press("Enter");
  };
  await openSplit();
  await expect(dialog(page).getByLabel("New chapter's title")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.locator(".cm-content")).toBeFocused();
  await openSplit();
  await expect(dialog(page).getByLabel("New chapter's title")).toBeFocused();
  await page.keyboard.type("Low water");
  await page.keyboard.press("Enter");
  await expect(pageTitle(page)).toHaveText("Low water");
  await expect(page.locator(".cm-content")).toBeFocused();

  const more = actions(page, "Chapter 1").locator("summary");
  const openJoin = async () => {
    await more.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "Join to next chapter" }).focus();
    await page.keyboard.press("Enter");
  };
  await openJoin();
  await expect(dialog(page).getByLabel("Scene break between them")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await expect(more).toBeFocused();
  await openJoin();
  await expect(dialog(page).getByLabel("Scene break between them")).toBeFocused();
  await page.keyboard.press("Space");
  await page.keyboard.press("Tab");
  await expect(dialog(page).getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(chapterTitles(page)).toHaveText(["Chapter 1"]);
  await expect(lines(page)).toHaveText(TEXT.split("\n"));
});

test("says when the caret has no writing on one side", async ({ page, request }) => {
  const chapter = await newChapter(request, TEXT);
  await openChapter(page, chapter);
  await caretAt(page, 0);
  await chooseTool(page, "Split chapter here");
  await expect(notice(page)).toContainText("Put the caret where there's writing before and after it, then choose Split chapter here.");
  await typeAtEnd(page, " Late.");
  await expect.poll(async () => (await serverChapter(request, chapter.chapterId)).content).toBe(`${TEXT} Late.`);
});

test("splits a chapter saved with Windows line endings where the caret is", async ({ page, request }) => {
  const chapter = await newChapter(request, TEXT.replaceAll("\n", "\r\n"));
  await openChapter(page, chapter);
  await caretAt(page, 4);
  await chooseTool(page, "Split chapter here");
  await dialog(page).getByRole("button", { name: "Split", exact: true }).click();
  await expect(lines(page)).toHaveText(SECOND.split("\n"));
  const [, second] = (await detailOf(request, chapter.projectId)).chapters;
  expect((await serverChapter(request, second.id)).content).toBe(SECOND.replaceAll("\n", "\r\n"));
});

test("finishes a split whose answer was lost, without splitting twice", async ({ page, request }) => {
  const chapter = await newChapter(request, TEXT);
  const sent = await loseFirstAnswer(page, "split");
  await openChapter(page, chapter);
  await caretAt(page, 4);
  await chooseTool(page, "Split chapter here");
  const title = dialog(page).getByLabel("New chapter's title");
  await title.fill("Low water");
  await dialog(page).getByRole("button", { name: "Split", exact: true }).click();
  await expect(dialog(page).getByRole("alert")).toContainText("Lantern didn't hear back");
  await expect(title).not.toBeEditable();
  await dialog(page).getByRole("button", { name: "Split", exact: true }).click();
  await expect(pageTitle(page)).toHaveText("Low water");
  expect(sent).toHaveLength(2);
  expect(sent[1]).toEqual(sent[0]);
  expect(await outlineOf(request, chapter.projectId)).toEqual(["Chapter 1", "Low water"]);
});

test("shows what the server has when a lost join is left alone", async ({ page, request }) => {
  const chapter = await newChapter(request, FIRST);
  await addChapter(request, chapter, "Low water", SECOND);
  await loseFirstAnswer(page, "join");
  await openChapter(page, chapter);
  await typeAtEnd(page, " Late.");
  await chooseJoin(page, "Chapter 1");
  await dialog(page).getByRole("button", { name: "Join", exact: true }).click();
  await expect(dialog(page).getByRole("alert")).toContainText("Lantern didn't hear back");
  await dialog(page).getByRole("button", { name: "Cancel" }).click();
  await expect(notice(page)).toContainText("Check the chapter list before trying again.");
  await expect(chapterTitles(page)).toHaveText(["Chapter 1"]);
  await expect(lines(page)).toHaveText(`${FIRST} Late.\n\n***\n\n${SECOND}`.split("\n"));
  await typeAtEnd(page, " The end.");
  await expect.poll(async () => (await serverChapter(request, chapter.chapterId)).content).toBe(`${FIRST} Late.\n\n***\n\n${SECOND} The end.`);
});

test("opens the chapter again when it changed somewhere else", async ({ page, request }) => {
  const chapter = await newChapter(request, TEXT);
  await openChapter(page, chapter);
  await caretAt(page, 4);
  await chooseTool(page, "Split chapter here");
  await expect(dialog(page)).toBeVisible();
  const { version } = await serverChapter(request, chapter.chapterId);
  await request.put(`${API}/api/chapters/${chapter.chapterId}`, { data: { content: `Elsewhere.\n\n${TEXT}`, baseVersion: version } });
  await dialog(page).getByRole("button", { name: "Split", exact: true }).click();
  await expect(notice(page)).toContainText("“Chapter 1” changed somewhere else, so nothing was split. Look it over, then try again.");
  await expect(lines(page).first()).toHaveText("Elsewhere.");
  expect(await outlineOf(request, chapter.projectId)).toEqual(["Chapter 1"]);
});

test("names the chapters when an AI draft is waiting, and lets the writer carry on", async ({ page, request }) => {
  const chapter = await newChapter(request, FIRST);
  const second = await addChapter(request, chapter, "Low water", SECOND);
  const call = await connectClient();
  await call("edit_chapter", { chapter_id: second.chapterId, base_version: 1, edits: [{ old_text: "Nobody came.", new_text: "No one came." }] });
  await openChapter(page, chapter);
  await chooseJoin(page, "Chapter 1");
  await dialog(page).getByRole("button", { name: "Join", exact: true }).click();
  await expect(dialog(page).getByRole("alert")).toHaveText("“Chapter 1” or “Low water” has an AI draft waiting. Accept or discard it, then try again.");
  await dialog(page).getByRole("button", { name: "Cancel" }).click();
  await typeAtEnd(page, " Late.");
  await expect.poll(async () => (await serverChapter(request, chapter.chapterId)).content).toBe(`${FIRST} Late.`);
});

test("joins from the drawer on a phone, and leaves Join out for the last chapter", async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const chapter = await newChapter(request, FIRST);
  await addChapter(request, chapter, "Low water", `# The tide\n\n${SECOND}`);
  await page.goto(`/#/p/${chapter.projectId}/${chapter.chapterId}`);
  await expect(pageTitle(page)).toHaveText("Chapter 1");
  await expect(lines(page).first()).toBeVisible();
  await page.locator(".desk-more > summary", { hasText: "More" }).click();
  await expect(page.getByRole("button", { name: "Split chapter here" })).toBeDisabled();
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Chapters", exact: true }).click();
  await actions(page, "Low water").locator("summary").click();
  await expect(actions(page, "Low water").getByRole("button", { name: "Delete" })).toBeVisible();
  await expect(actions(page, "Low water").getByRole("button", { name: "Join to next chapter" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await chooseJoin(page, "Chapter 1");
  await expect(dialog(page)).toContainText("“Low water” starts with its own heading, “The tide”. It stays in the text.");
  await dialog(page).getByRole("button", { name: "Join", exact: true }).click();
  await expect(notice(page)).toContainText("Joined.");
  await expect.poll(async () => (await serverChapter(request, chapter.chapterId)).content).toBe(`${FIRST}\n\n***\n\n# The tide\n\n${SECOND}`);
  await expect(page.locator(".cm-content")).toContainText("Nobody came.");
});

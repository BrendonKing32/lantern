// Relationships between Story Guide entries (docs/design/relationships.md).
import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { API, newChapter, openChapter, unique } from "./lantern";

const WIDE = { width: 1440, height: 900 };
test.use({ viewport: WIDE });

type Kind = "character" | "place" | "thing";
async function made(request: APIRequestContext, path: string, data: object): Promise<string> {
  const res = await request.post(`${API}${path}`, { data });
  expect(res.ok(), await res.text()).toBe(true);
  return (await res.json()).id;
}
const addEntry = (request: APIRequestContext, projectId: string, name: string, kind: Kind = "character") =>
  made(request, `/api/projects/${projectId}/bible`, { name, kind });
const relate = (request: APIRequestContext, projectId: string, from: string, to: string, label: string, backLabel = "") =>
  made(request, `/api/projects/${projectId}/relationships`, { from, to, label, backLabel });
const saved = async (request: APIRequestContext, projectId: string): Promise<{ label: string; back_label: string }[]> =>
  (await request.get(`${API}/api/projects/${projectId}/relationships`)).json();

async function novel(request: APIRequestContext, text = "[[Mara]] saw [[Tom Hale]].") {
  const chapter = await newChapter(request, text);
  const mara = await addEntry(request, chapter.projectId, "Mara");
  const tom = await addEntry(request, chapter.projectId, "Tom Hale");
  const house = await addEntry(request, chapter.projectId, "Mill House", "place");
  return { ...chapter, mara, tom, house };
}
async function inSeries(request: APIRequestContext, projectId: string) {
  const title = `Saga ${unique()}`;
  const list: { id: string; title: string }[] = await (await request.post(`${API}/api/series`, { data: { title } })).json();
  const seriesId = list.find((s) => s.title === title)!.id;
  await join(request, projectId, seriesId);
  return { seriesId, title };
}
async function join(request: APIRequestContext, projectId: string, series_id: string | null) {
  expect((await request.put(`${API}/api/projects/${projectId}/series`, { data: { series_id } })).ok()).toBe(true);
}

const guide = (page: Page) => page.getByRole("region", { name: "Story Guide", exact: true });
const section = (page: Page) => guide(page).getByRole("region", { name: "Relationships" });
const lines = (within: Locator) => within.locator(".relationship-list .relationship-text");
const choose = (page: Page, name: string) => guide(page).locator(".bible-list .bible-item", { hasText: name }).click();
async function openGuide(page: Page, entry?: string) {
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: "Story Guide", exact: true }).click();
  if (entry) await choose(page, entry);
}
const words = (page: Page, name: string) => section(page).getByLabel(`How ${name} is related`);
const link = (page: Page, name: string) => page.locator(".page .cm-content").getByText(name, { exact: true });
const peek = (page: Page) => page.locator("aside.peek");
const pane = (page: Page) => page.locator("aside.reference");

test("joins two entries, and shows it on both and in the link peek, by the entries' names now", async ({ page, request }) => {
  const book = await novel(request);
  await openChapter(page, book);
  await openGuide(page, "Mara");
  await section(page).getByRole("button", { name: "Add a relationship" }).click();
  await expect(words(page, "Mara")).toBeFocused();
  await expect(section(page).locator("optgroup")).toHaveCount(2);
  await page.keyboard.type("sister of");
  await section(page).getByLabel("Related entry").selectOption({ label: "Tom Hale" });
  await expect(section(page).getByLabel("On Tom Hale's card (optional)")).toBeVisible();
  await page.keyboard.press("Tab");
  await section(page).getByRole("button", { name: "Add", exact: true }).click();
  await expect(lines(section(page))).toHaveText(["sister of Tom Hale"]);
  await expect(section(page).getByRole("button", { name: "Add a relationship" })).toBeFocused();

  // Between the notes and the attachments.
  expect(await guide(page).locator(".entry").evaluate((el) =>
    [...el.querySelectorAll(".entry-body, .relationships, .entry-attachments")].map((e) => e.classList[0]))).toEqual(["entry-body", "relationships", "entry-attachments"]);

  await section(page).getByRole("button", { name: "Tom Hale", exact: true }).click();
  await expect(guide(page).getByLabel("Name", { exact: true })).toHaveValue("Tom Hale");
  await expect(lines(section(page))).toHaveText(["Mara: sister of Tom Hale"]);
  await guide(page).getByLabel("Name", { exact: true }).fill("Tom Vell");
  await page.keyboard.press("Enter");
  await expect(lines(section(page))).toHaveText(["Mara: sister of Tom Vell"]);
  await choose(page, "Mara");
  await expect(lines(section(page))).toHaveText(["sister of Tom Vell"]);

  await page.getByRole("button", { name: /Back to/ }).click();
  await link(page, "Mara").click();
  await expect(lines(peek(page))).toHaveText(["sister of Tom Vell"]);
  await peek(page).getByRole("button", { name: "Tom Vell" }).click();
  await expect(page.getByRole("complementary", { name: "Story Guide: Tom Vell" })).toBeFocused();
  await expect(lines(peek(page))).toHaveText(["Mara: sister of Tom Vell"]);
  await page.keyboard.press("Escape");
  await expect(peek(page)).toHaveCount(0);
});

test("changes a relationship from its other end, removes it and undoes that", async ({ page, request }) => {
  const book = await novel(request);
  await relate(request, book.projectId, book.mara, book.tom, "sister of");
  await relate(request, book.projectId, book.mara, book.house, "lives at");
  await openChapter(page, book);
  await openGuide(page, "Tom Hale");
  await section(page).getByRole("button", { name: "Edit Mara: sister of Tom Hale" }).click();
  await expect(words(page, "Mara")).toHaveValue("sister of");
  await words(page, "Mara").fill("twin of");
  await section(page).getByLabel("On Tom Hale's card (optional)").fill("brother of");
  await page.keyboard.press("Enter");
  await expect(lines(section(page))).toHaveText(["brother of Mara"]);
  await expect(section(page).getByRole("button", { name: "Edit brother of Mara" })).toBeFocused();
  await choose(page, "Mara");
  await expect(lines(section(page))).toHaveText(["twin of Tom Hale", "lives at Mill House"]);

  await section(page).getByRole("button", { name: "Remove twin of Tom Hale" }).click();
  await expect(lines(section(page))).toHaveText(["lives at Mill House"]);
  await expect(section(page).getByText("Removed “twin of Tom Hale”.")).toBeVisible();
  const undo = section(page).getByRole("button", { name: "Undo removing twin of Tom Hale" });
  await expect(undo).toBeFocused();
  expect(await saved(request, book.projectId)).toHaveLength(1);
  await undo.click();
  await expect(lines(section(page))).toHaveText(["lives at Mill House", "twin of Tom Hale"]);
  await expect(undo).toHaveCount(0);
  expect((await saved(request, book.projectId))[1]).toMatchObject({ label: "twin of", back_label: "brother of" });

  // Undo goes when the writer leaves the entry.
  await section(page).getByRole("button", { name: "Remove lives at Mill House" }).click();
  await expect(section(page).getByRole("button", { name: /^Undo/ })).toBeVisible();
  await choose(page, "Mill House");
  await choose(page, "Mara");
  await expect(lines(section(page))).toHaveText(["twin of Tom Hale"]);
  await expect(section(page).getByRole("button", { name: /^Undo/ })).toHaveCount(0);
});

test("says why one can't be added, and asks before dropping what's written", async ({ page, request }) => {
  const book = await novel(request);
  await relate(request, book.projectId, book.mara, book.tom, "sister of");
  await openChapter(page, book);
  await openGuide(page, "Mara");
  const add = section(page).getByRole("button", { name: "Add", exact: true });
  await section(page).getByRole("button", { name: "Add a relationship" }).click();
  await expect(add).toBeDisabled();
  await words(page, "Mara").fill("Sister of");
  await section(page).getByLabel("Related entry").selectOption({ label: "Tom Hale" });
  await add.click();
  await expect(section(page).getByRole("alert")).toContainText("already have the relationship “Sister of”");

  const asked: string[] = [];
  let answer = false;
  page.on("dialog", (dialog) => { asked.push(dialog.message()); void (answer ? dialog.accept() : dialog.dismiss()); });
  await choose(page, "Tom Hale");
  await page.getByRole("button", { name: /Back to/ }).click();
  await expect(words(page, "Mara")).toHaveValue("Sister of");
  expect(asked).toEqual(Array(2).fill("Leave without saving? What you wrote about how “Mara” is related will be lost."));
  answer = true;
  await choose(page, "Tom Hale");
  await expect(lines(section(page))).toHaveText(["Mara: sister of Tom Hale"]);
  expect(asked).toHaveLength(3);
  await choose(page, "Mara");
  await expect(section(page).getByRole("form")).toHaveCount(0);
  expect(asked).toHaveLength(3);
});

test("goes with a deleted entry, whose question counts them", async ({ page, request }) => {
  const book = await novel(request);
  await relate(request, book.projectId, book.mara, book.tom, "sister of");
  await relate(request, book.projectId, book.house, book.tom, "built by");
  await openChapter(page, book);
  await openGuide(page, "Tom Hale");
  let asked = "";
  page.once("dialog", (dialog) => { asked = dialog.message(); void dialog.accept(); });
  await guide(page).getByRole("button", { name: "Delete" }).click();
  await choose(page, "Mara");
  expect(asked).toContain("Its 2 relationships go with it.");
  await expect(section(page).getByRole("button", { name: "Add a relationship" })).toBeVisible();
  await expect(lines(section(page))).toHaveCount(0);
});

test("joins a novel's entry to one of its series, which comes and goes with the series", async ({ page, request }) => {
  const book = await novel(request);
  const { seriesId, title } = await inSeries(request, book.projectId);
  // The series has a Mara too, which the novel's own hides in links.
  await made(request, `/api/series/${seriesId}/entries`, { name: "Mara", kind: "character" });
  await openChapter(page, book);
  await openGuide(page, "Tom Hale");
  await section(page).getByRole("button", { name: "Add a relationship" }).click();
  await words(page, "Tom Hale").fill("named after");
  const theirs = section(page).getByLabel("Related entry").locator(`optgroup[label="From the series “${title}”"] option`, { hasText: "Mara" });
  await section(page).getByLabel("Related entry").selectOption((await theirs.getAttribute("value"))!);
  await section(page).getByRole("button", { name: "Add", exact: true }).click();
  await expect(lines(section(page))).toHaveText(["named after Mara"]);

  // The series entry's card shows it, and it can be changed there but not added to.
  await section(page).getByRole("button", { name: "Mara", exact: true }).click();
  await expect(guide(page).getByRole("article", { name: "Series entry Mara" })).toBeVisible();
  await expect(lines(section(page))).toHaveText(["Tom Hale: named after Mara"]);
  await expect(section(page).getByRole("button", { name: "Add a relationship" })).toHaveCount(0);
  await section(page).getByRole("button", { name: /^Edit/ }).click();
  await section(page).getByLabel("On Mara's card (optional)").fill("namesake of");
  await section(page).getByRole("button", { name: "Save" }).click();
  await expect(lines(section(page))).toHaveText(["namesake of Tom Hale"]);

  // In the peek the name shows the series' Mara, not the novel's.
  await page.getByRole("button", { name: /Back to/ }).click();
  await link(page, "Tom Hale").click();
  await peek(page).getByRole("button", { name: "Mara", exact: true }).click();
  await expect(page.getByRole("complementary", { name: "Series Story Guide: Mara" })).toBeVisible();
  await peek(page).getByRole("button", { name: "Tom Hale" }).click();

  const comeBack = () => page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await join(request, book.projectId, null);
  await comeBack();
  await expect(lines(peek(page))).toHaveCount(0);
  await join(request, book.projectId, seriesId);
  await comeBack();
  await expect(lines(peek(page))).toHaveText(["named after Mara"]);
});

test("shows six in the link peek and the reference pane, where a name opens in the pane", async ({ page, request }) => {
  const book = await novel(request);
  for (let i = 1; i <= 8; i++) await relate(request, book.projectId, book.mara, book.tom, `reason ${i} for`);
  await openChapter(page, book);
  await link(page, "Mara").click();
  await expect(lines(peek(page))).toHaveCount(6);
  await peek(page).getByRole("button", { name: "Keep open beside the page" }).click();
  await expect(lines(pane(page))).toHaveCount(6);
  await expect(pane(page).getByRole("button", { name: "and 2 more" })).toBeVisible();

  // Typing in the chapter leaves the pane alone.
  const drawn = () => pane(page).evaluate((el) => {
    const props = Object.entries(el).find(([key]) => key.startsWith("__reactProps$"))?.[1];
    const w = window as unknown as { was?: unknown };
    const same = props !== undefined && w.was === props;
    w.was = props;
    return same;
  });
  await page.locator(".page .cm-content").click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(" One");
  await expect(page.locator(".save-state").first()).toHaveText("Saved");
  await drawn();
  await page.keyboard.type(" two.");
  expect(await drawn()).toBe(true);

  await pane(page).getByRole("button", { name: "Tom Hale" }).first().click();
  await expect(page.getByRole("complementary", { name: "Reference: Tom Hale" })).toBeVisible();
  await expect(pane(page).getByLabel("Reference", { exact: true })).toBeFocused();
  await expect(lines(pane(page)).first()).toHaveText("Mara: reason 1 for Tom Hale");
  await pane(page).getByRole("button", { name: "and 2 more" }).click();
  await expect(lines(section(page))).toHaveCount(8);
  await expect(guide(page).getByLabel("Name", { exact: true })).toHaveValue("Tom Hale");
});

test("can be read offline from this device, but not changed", async ({ page, context, request }) => {
  const book = await novel(request);
  await relate(request, book.projectId, book.mara, book.tom, "sister of");
  await openChapter(page, book);
  await openGuide(page, "Mara");
  await expect(lines(section(page))).toHaveText(["sister of Tom Hale"]);
  await context.setOffline(true);
  await expect(section(page).getByText("Offline: relationships can be read but not changed.")).toBeVisible();
  for (const name of ["Edit sister of Tom Hale", "Remove sister of Tom Hale", "Add a relationship"]) {
    await expect(section(page).getByRole("button", { name })).toBeDisabled();
  }
  await context.setOffline(false);

  // Opened with nothing but this device's copy: everything the page asks Lantern for fails.
  await page.route("**/api/**", (route) => route.abort());
  await page.reload();
  await choose(page, "Tom Hale");
  await expect(lines(section(page))).toHaveText(["Mara: sister of Tom Hale"]);
  await expect(section(page).getByRole("button", { name: "Add a relationship" })).toBeDisabled();
});

/** Three chapters, with the first open for writing. */
async function threeChapters(request: APIRequestContext) {
  const book = await novel(request);
  await request.patch(`${API}/api/chapters/${book.chapterId}`, { data: { title: "Arrival" } });
  const [dismissed, wedding] = [
    await made(request, `/api/projects/${book.projectId}/chapters`, { title: "Dismissed" }),
    await made(request, `/api/projects/${book.projectId}/chapters`, { title: "The wedding" }),
  ];
  return { ...book, dismissed, wedding };
}
const hold = async (request: APIRequestContext, id: string, data: { fromChapterId?: string; untilChapterId?: string }) =>
  expect((await request.patch(`${API}/api/relationships/${id}`, { data })).ok()).toBe(true);
const when = (page: Page) => section(page).getByText("When does it hold?");

test("says from which chapter a relationship holds and until which", async ({ page, request }) => {
  const book = await threeChapters(request);
  await openChapter(page, book);
  await openGuide(page, "Mara");
  await section(page).getByRole("button", { name: "Add a relationship" }).click();
  await words(page, "Mara").fill("married to");
  await section(page).getByLabel("Related entry").selectOption({ label: "Tom Hale" });
  // Closed until it's wanted.
  await expect(section(page).getByLabel("From", { exact: true })).toBeHidden();
  await when(page).click();
  await expect(section(page).getByLabel("From", { exact: true }).locator("option"))
    .toHaveText(["The start of the book", "1. Arrival", "2. Dismissed", "3. The wedding"]);
  await section(page).getByLabel("From", { exact: true }).selectOption({ label: "3. The wedding" });
  await section(page).getByRole("button", { name: "Add", exact: true }).click();
  await expect(lines(section(page))).toHaveText(["married to Tom Hale, from chapter 3, The wedding"]);

  // The other card has the same words, and its form opens with the chapters showing.
  await choose(page, "Tom Hale");
  await expect(lines(section(page))).toHaveText(["Mara: married to Tom Hale, from chapter 3, The wedding"]);
  await section(page).getByRole("button", { name: /^Edit Mara: married to/ }).click();
  await expect(section(page).getByLabel("From", { exact: true })).toHaveValue(book.wedding);
  await section(page).getByLabel("Until", { exact: true }).selectOption({ label: "2. Dismissed" });
  await section(page).getByRole("button", { name: "Save" }).click();
  await expect(section(page).getByRole("alert")).toContainText("would end before it starts");
  await section(page).getByLabel("From", { exact: true }).selectOption({ label: "The start of the book" });
  await section(page).getByRole("button", { name: "Save" }).click();
  await expect(lines(section(page))).toHaveText(["Mara: married to Tom Hale, until chapter 2, Dismissed"]);

  // Undo puts the chapters back too.
  await section(page).getByRole("button", { name: /^Remove/ }).click();
  await section(page).getByRole("button", { name: /^Undo/ }).click();
  await expect(lines(section(page))).toHaveText(["Mara: married to Tom Hale, until chapter 2, Dismissed"]);
  expect(await saved(request, book.projectId)).toMatchObject([{ from_chapter_id: null, until_chapter_id: book.dismissed }]);
});

test("asks before dropping chapters that were chosen but not saved", async ({ page, request }) => {
  const book = await threeChapters(request);
  await relate(request, book.projectId, book.mara, book.tom, "married to");
  await openChapter(page, book);
  await openGuide(page, "Mara");
  await section(page).getByRole("button", { name: "Edit married to Tom Hale" }).click();
  await when(page).click();
  await section(page).getByLabel("Until", { exact: true }).selectOption({ label: "2. Dismissed" });
  let asked = 0;
  page.once("dialog", (dialog) => { asked++; void dialog.dismiss(); });
  await choose(page, "Tom Hale");
  await expect(section(page).getByLabel("Until", { exact: true })).toHaveValue(book.dismissed);
  expect(asked).toBe(1);
});

test("keeps a deleted chapter's place, and says when chapters are the other way round", async ({ page, request }) => {
  const book = await threeChapters(request);
  const married = await relate(request, book.projectId, book.mara, book.tom, "married to");
  await hold(request, married, { fromChapterId: book.dismissed, untilChapterId: book.wedding });
  await request.delete(`${API}/api/chapters/${book.dismissed}`);
  await openChapter(page, book);
  await openGuide(page, "Mara");
  await expect(lines(section(page))).toHaveText(["married to Tom Hale, from a deleted chapter, until chapter 2, The wedding"]);
  // Changing the words leaves it there.
  await section(page).getByRole("button", { name: /^Edit/ }).click();
  await expect(section(page).getByLabel("From", { exact: true }).locator("option:checked")).toHaveText("A deleted chapter");
  await words(page, "Mara").fill("wife of");
  await section(page).getByRole("button", { name: "Save" }).click();
  await expect(lines(section(page))).toHaveText(["wife of Tom Hale, from a deleted chapter, until chapter 2, The wedding"]);

  await request.post(`${API}/api/chapters/${book.dismissed}/restore`);
  expect((await request.put(`${API}/api/projects/${book.projectId}/order`, { data: { chapterIds: [book.chapterId, book.wedding, book.dismissed] } })).ok()).toBe(true);
  await page.reload();
  await choose(page, "Mara");
  await expect(lines(section(page))).toHaveText([/^wife of Tom Hale, from chapter 3, Dismissed, until chapter 2, The wedding These chapters are now the other way round\. Edit$/]);
  await section(page).getByRole("button", { name: /^Edit the chapters of wife of Tom Hale/ }).click();
  await section(page).getByLabel("Until", { exact: true }).selectOption({ label: "The end of the book" });
  await section(page).getByRole("button", { name: "Save" }).click();
  await expect(lines(section(page))).toHaveText(["wife of Tom Hale, from chapter 3, Dismissed"]);
});

test("lists what holds in the open chapter first, in the link peek and the reference pane", async ({ page, request }) => {
  const book = await threeChapters(request);
  await hold(request, await relate(request, book.projectId, book.mara, book.tom, "married to"), { fromChapterId: book.wedding });
  await relate(request, book.projectId, book.mara, book.house, "born in");
  await hold(request, await relate(request, book.projectId, book.mara, book.tom, "in service with"), { untilChapterId: book.dismissed });
  await openChapter(page, book);
  await link(page, "Mara").click();
  const now = (within: Locator) => within.getByRole("list", { name: "Relationships" }).locator(".relationship-text");
  const other = (within: Locator) => within.getByRole("list", { name: "At other times" }).locator(".relationship-text");
  await expect(now(peek(page))).toHaveText(["born in Mill House", "in service with Tom Hale, until chapter 2, Dismissed"]);
  await expect(other(peek(page))).toHaveText(["married to Tom Hale, from chapter 3, The wedding"]);
  await peek(page).getByRole("button", { name: "Keep open beside the page" }).click();
  await expect(other(pane(page))).toHaveText(["married to Tom Hale, from chapter 3, The wedding"]);

  // The pane stays as another chapter is opened, and follows it.
  await openChapter(page, { ...book, chapterId: book.wedding });
  await expect(now(pane(page))).toHaveText(["married to Tom Hale, from chapter 3, The wedding", "born in Mill House"]);
  await expect(other(pane(page))).toHaveText(["in service with Tom Hale, until chapter 2, Dismissed"]);
});

test("keeps a relationship in step as a chapter is split and joined again", async ({ page, request }) => {
  const book = await threeChapters(request);
  await hold(request, await relate(request, book.projectId, book.mara, book.tom, "in service with"), { untilChapterId: book.chapterId });
  const text = (await (await request.get(`${API}/api/chapters/${book.chapterId}`)).json()) as { content: string; version: number };
  const newId = randomUUID();
  const split = await request.post(`${API}/api/chapters/${book.chapterId}/split`, {
    data: { newId, at: text.content.indexOf("[[Tom"), title: "Low water", baseVersion: text.version },
  });
  expect(split.status(), await split.text()).toBe(201);
  await openChapter(page, book);
  await openGuide(page, "Mara");
  await expect(lines(section(page))).toHaveText(["in service with Tom Hale, until chapter 2, Low water"]);
  const join = await request.post(`${API}/api/chapters/${book.chapterId}/join`, {
    data: { nextId: newId, separator: "blank", baseVersions: { first: text.version + 1, next: 1 } },
  });
  expect(join.status(), await join.text()).toBe(200);
  await page.reload();
  await choose(page, "Mara");
  await expect(lines(section(page))).toHaveText(["in service with Tom Hale, until chapter 1, Arrival"]);
});

const seriesGuide = (page: Page) => page.getByRole("region", { name: "Series Story Guide", exact: true });
const seriesSection = (page: Page) => seriesGuide(page).getByRole("region", { name: "Relationships" });
const chooseSeries = (page: Page, name: string) => seriesGuide(page).locator(".bible-list .bible-item", { hasText: name }).click();

/** Two novels in a series with The Sea and The Crown, neither novel having entries of its own by those names. */
async function saga(request: APIRequestContext) {
  const first = await novel(request, "[[The Sea]] rose.");
  const second = await novel(request, "[[The Sea]] fell.");
  const { seriesId, title } = await inSeries(request, first.projectId);
  await join(request, second.projectId, seriesId);
  const sea = await made(request, `/api/series/${seriesId}/entries`, { name: "The Sea", kind: "place" });
  const crown = await made(request, `/api/series/${seriesId}/entries`, { name: "The Crown", kind: "thing" });
  const relateSeries = (from: string, to: string, label: string, backLabel = "") =>
    made(request, `/api/series/${seriesId}/relationships`, { from, to, label, backLabel });
  return { first, second, seriesId, title, sea, crown, relateSeries };
}

test("joins two entries in the series guide, and shows it read-only in both novels", async ({ page, request }) => {
  const { first, second, seriesId, sea } = await saga(request);
  await relate(request, first.projectId, first.mara, sea, "afraid of");
  await page.goto(`/#/series/${seriesId}/guide`);
  await chooseSeries(page, "The Sea");
  await seriesSection(page).getByRole("button", { name: "Add a relationship" }).click();
  // Only the series' own entries are offered.
  await expect(seriesSection(page).getByLabel("Related entry").locator("option")).toHaveText(["Choose an entry…", "The Crown"]);
  await seriesSection(page).getByLabel("How The Sea is related").fill("hides");
  await seriesSection(page).getByLabel("Related entry").selectOption({ label: "The Crown" });
  await seriesSection(page).getByLabel("On The Crown's card (optional)").fill("lost in");
  await seriesSection(page).getByRole("button", { name: "Add", exact: true }).click();
  await expect(lines(seriesSection(page))).toHaveText(["hides The Crown"]);
  await seriesSection(page).getByRole("button", { name: "The Crown", exact: true }).click();
  await expect(lines(seriesSection(page))).toHaveText(["lost in The Sea"]);

  // It's changed, removed and put back there.
  await seriesSection(page).getByRole("button", { name: "Edit lost in The Sea" }).click();
  await seriesSection(page).getByLabel("On The Crown's card (optional)").fill("sunk in");
  await seriesSection(page).getByRole("button", { name: "Save" }).click();
  await expect(lines(seriesSection(page))).toHaveText(["sunk in The Sea"]);
  await seriesSection(page).getByRole("button", { name: "Remove sunk in The Sea" }).click();
  await expect(lines(seriesSection(page).locator("ul"))).toHaveCount(0);
  await seriesSection(page).getByRole("button", { name: "Undo removing sunk in The Sea" }).click();
  await expect(lines(seriesSection(page))).toHaveText(["sunk in The Sea"]);

  for (const [book, shown] of [[first, ["Mara: afraid of The Sea", "hides The Crown series"]], [second, ["hides The Crown series"]]] as const) {
    await openChapter(page, book);
    await link(page, "The Sea").click();
    await expect(lines(peek(page))).toHaveText([...shown]);
    await peek(page).getByRole("button", { name: "Keep open beside the page" }).click();
    await expect(lines(pane(page))).toHaveText([...shown]);
    await openGuide(page, "The Sea");
    await expect(lines(section(page))).toHaveText([...shown]);
    await expect(section(page).getByRole("button", { name: /^(Edit|Remove) hides/ })).toHaveCount(0);
    await section(page).getByRole("button", { name: "The Crown", exact: true }).click();
    await expect(lines(section(page))).toHaveText(["sunk in The Sea series"]);
    await expect(section(page).getByRole("button", { name: /^(Edit|Remove|Add)/ })).toHaveCount(0);
  }
});

test("asks before the series guide drops what's written, whichever way out", async ({ page, request }) => {
  const { first, seriesId, sea } = await saga(request);
  // Opened from the shelf, then from the novel at an entry, so Back has a page to go to.
  await page.goto("/#/");
  await expect(page.getByRole("link", { name: /^Story Guide for/ }).first()).toBeVisible();
  await page.goto(`/#/series/${seriesId}/guide?entry=${sea}&from=${first.projectId}`);
  const form = seriesSection(page).getByLabel("How The Sea is related");
  await seriesSection(page).getByRole("button", { name: "Add a relationship" }).click();
  await form.fill("hides");
  const here = page.url();

  let asked = 0;
  let answer = false;
  page.on("dialog", (dialog) => {
    asked++;
    expect(dialog.message()).toBe("Leave without saving? What you wrote about how “The Sea” is related will be lost.");
    void (answer ? dialog.accept() : dialog.dismiss());
  });
  const nav = page.getByRole("navigation", { name: "This series" });
  const ways = [
    () => chooseSeries(page, "The Crown"),
    () => page.getByRole("group", { name: "New series entry" }).getByRole("button", { name: "+ Character" }).click(),
    () => nav.getByRole("link", { name: "Story Guide" }).click(),
    () => nav.getByRole("link", { name: "Search series" }).click(),
    () => nav.getByRole("link", { name: "Timeline" }).click(),
    () => page.getByRole("link", { name: "Back to shelf" }).click(),
    () => page.getByRole("link", { name: /^← Back to/ }).click(),
    () => page.evaluate(() => history.back()),
  ];
  for (const [i, leave] of ways.entries()) {
    await leave();
    await expect.poll(() => asked, `way ${i}`).toBe(i + 1);
    await expect(form).toHaveValue("hides");
    await expect(page).toHaveURL(here);
  }
  answer = true;
  await nav.getByRole("link", { name: "Timeline" }).click();
  await expect(form).toHaveCount(0);
  await expect(page).toHaveURL(/timeline/);
  expect(asked).toBe(ways.length + 1);
});

test("counts them in the question before a series entry is deleted, and says a novel's go too", async ({ page, request }) => {
  const { first, seriesId, sea, crown, relateSeries } = await saga(request);
  await relateSeries(sea, crown, "hides");
  await relateSeries(crown, sea, "calls to");
  await relate(request, first.projectId, first.mara, sea, "afraid of");
  await page.goto(`/#/series/${seriesId}/guide?entry=${sea}`);
  await expect(lines(seriesSection(page))).toHaveCount(2);
  let asked = "";
  page.once("dialog", (dialog) => { asked = dialog.message(); void dialog.accept(); });
  await seriesGuide(page).getByRole("button", { name: "Delete" }).click();
  await chooseSeries(page, "The Crown");
  expect(asked).toContain("Its 2 relationships go with it. So does any relationship made to it in a novel.");
  await expect(seriesSection(page).getByText("Add another entry to say how the two are related.")).toBeVisible();
  await expect(lines(seriesSection(page))).toHaveCount(0);
  expect(await saved(request, first.projectId)).toEqual([]);
});

test("a series guide's can be read offline from this device, but not changed, and it says when they aren't there", async ({ page, context, request }) => {
  const { seriesId, sea, crown, relateSeries } = await saga(request);
  await relateSeries(sea, crown, "hides");
  await page.goto(`/#/series/${seriesId}/guide?entry=${sea}`);
  await expect(lines(seriesSection(page))).toHaveText(["hides The Crown"]);
  await context.setOffline(true);
  for (const name of ["Edit hides The Crown", "Remove hides The Crown", "Add a relationship"]) {
    await expect(seriesSection(page).getByRole("button", { name })).toBeDisabled();
  }
  await context.setOffline(false);
  await page.route("**/api/**", (route) => route.abort());
  await page.reload();
  await expect(lines(seriesSection(page))).toHaveText(["hides The Crown"]);
  await expect(seriesSection(page).getByRole("button", { name: "Add a relationship" })).toBeDisabled();

  // The entries can be here without them, from one of the series' novels.
  await page.unroute("**/api/**");
  await page.route("**/api/series/*/relationships", (route) => route.abort());
  const { seriesId: other, sea: otherSea } = await saga(request);
  await page.goto(`/#/series/${other}/guide?entry=${otherSea}`);
  await expect(seriesGuide(page).getByText("The relationships in this series guide didn't load. Reload the page to try again.")).toBeVisible();
  await expect(seriesSection(page)).toHaveCount(0);
});

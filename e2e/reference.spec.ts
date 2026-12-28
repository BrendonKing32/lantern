// Reference: a chapter or guide entry kept open beside the page (docs/design/reference-pane.md).
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { connectClient } from "./connector";
import { API, newChapter, openChapter, saveState, serverChapter, unique, type Chapter } from "./lantern";

const WIDE = { width: 1440, height: 900 };
test.use({ viewport: WIDE });

const HOUSE = "The house stood at the end of the lane. [[Mara]] had the key.";

async function saveOnServer(request: APIRequestContext, chapterId: string, content: string, baseVersion: number) {
  expect((await request.put(`${API}/api/chapters/${chapterId}`, { data: { content, baseVersion } })).ok()).toBe(true);
}

async function addChapter(request: APIRequestContext, projectId: string, title: string, text = ""): Promise<string> {
  const created = await request.post(`${API}/api/projects/${projectId}/chapters`, { data: { title } });
  expect(created.ok()).toBe(true);
  const { id } = await created.json();
  if (text) await saveOnServer(request, id, text, 0);
  return id;
}

async function addEntry(request: APIRequestContext, projectId: string, data: { name: string; kind?: string; body?: string; aliases?: string[] }) {
  const created = await request.post(`${API}/api/projects/${projectId}/bible`, { data: { kind: "character", ...data } });
  expect(created.ok()).toBe(true);
  return (await created.json()) as { id: string };
}

/** A novel with a chapter to write in, "The house" to look at, and an entry for Mara. */
async function novel(request: APIRequestContext, text = "It was a dark night.") {
  const chapter = await newChapter(request, text);
  const house = await addChapter(request, chapter.projectId, "The house", HOUSE);
  await addEntry(request, chapter.projectId, { name: "Mara", body: "Keeps the light. Never sleeps.", aliases: ["The keeper"] });
  return { ...chapter, house };
}

const chapterText = (page: Page) => page.locator(".page .cm-content");
const pane = (page: Page) => page.locator("aside.reference");
const picker = (page: Page) => pane(page).getByRole("combobox", { name: "Reference" });
const reading = (page: Page) => pane(page).locator(".cm-content");
const note = (page: Page) => pane(page).locator(".reference-note");

const openFromList = (page: Page, title: string) =>
  page.locator(".chapter-open").filter({ has: page.locator(".chapter-title").getByText(title, { exact: true }) }).click();

async function toolsItem(page: Page): Promise<Locator> {
  await page.locator(".desk-more > summary", { hasText: "Tools" }).click();
  return page.locator(".desk-more-menu").getByRole("button", { name: "Reference", exact: true });
}
const toggleReference = async (page: Page) => (await toolsItem(page)).click();

/** Open the novel with a chapter in the pane. */
async function openWith(page: Page, chapter: Chapter, reference: string) {
  await openChapter(page, chapter);
  await toggleReference(page);
  await picker(page).selectOption({ label: reference });
}

async function type(page: Page, text: string) {
  await chapterText(page).click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(text);
}

test("keeps a chapter open beside the one being written, whose writing is saved", async ({ page, request }) => {
  const book = await novel(request);
  await openChapter(page, book);
  await toggleReference(page);
  await expect(picker(page)).toBeFocused();
  await expect(picker(page)).toHaveValue("");
  await expect(picker(page).locator("optgroup")).toHaveCount(2);
  await picker(page).selectOption({ label: "2. The house" });

  await expect(page.getByRole("complementary", { name: "Reference: Chapter 2, The house" })).toBeVisible();
  await expect(reading(page)).toHaveText(HOUSE);
  const [mine, theirs] = [await chapterText(page).boundingBox(), await pane(page).boundingBox()];
  expect(mine && theirs && mine.x + mine.width <= theirs.x).toBe(true);

  // Nothing typed at the reference changes it.
  await reading(page).click();
  await page.keyboard.type("XYZ");
  await page.keyboard.press("Delete");
  await expect(reading(page)).toHaveText(HOUSE);

  await type(page, " Rain came.");
  await expect(saveState(page)).toHaveText("Saved");
  expect((await serverChapter(request, book.chapterId)).content).toBe("It was a dark night. Rain came.");
  expect(await serverChapter(request, book.house)).toMatchObject({ content: HOUSE, version: 1 });
});

test("leaves the reference alone while the writer types and saves", async ({ page, request }) => {
  const book = await novel(request);
  await openWith(page, book, "2. The house");
  await expect(reading(page)).toHaveText(HOUSE);
  await type(page, " One");
  await expect(saveState(page)).toHaveText("Saved");

  // React gives an element new props each time it draws it, so the same ones mean it wasn't drawn.
  const drawn = () => pane(page).evaluate((el) => {
    const props = Object.entries(el).find(([key]) => key.startsWith("__reactProps$"))?.[1];
    const w = window as unknown as { was?: unknown };
    const same = w.was === props;
    w.was = props;
    return { found: props !== undefined, same };
  });
  expect(await drawn()).toEqual({ found: true, same: false });
  await page.keyboard.type(" two three four.");
  expect(await drawn()).toEqual({ found: true, same: true });
  await expect.poll(async () => (await serverChapter(request, book.chapterId)).content).toContain("four.");
  await expect(saveState(page)).toHaveText("Saved");
  expect(await drawn()).toEqual({ found: true, same: true });
});

test("undo in the chapter still works after the pane opens and closes", async ({ page, request }) => {
  const book = await novel(request);
  await openChapter(page, book);
  await type(page, " Rain.");
  await chapterText(page).evaluate((el) => { (window as unknown as { editor: Element }).editor = el; });
  const sameEditor = () => chapterText(page).evaluate((el) => (window as unknown as { editor: Element }).editor === el);

  await toggleReference(page);
  await picker(page).selectOption({ label: "2. The house" });
  await expect(reading(page)).toHaveText(HOUSE);
  expect(await sameEditor()).toBe(true);
  await pane(page).getByRole("button", { name: "Close reference" }).click();
  await expect(pane(page)).toHaveCount(0);
  expect(await sameEditor()).toBe(true);

  await expect(chapterText(page)).toBeFocused();
  await page.keyboard.press("ControlOrMeta+Z");
  await expect(chapterText(page).locator(".cm-line")).toHaveText(["It was a dark night."]);
  await page.keyboard.press("ControlOrMeta+Shift+Z");
  await expect(chapterText(page).locator(".cm-line")).toHaveText(["It was a dark night. Rain."]);
});

test("stays as the writer moves between chapters and reloads, at the same place, but not in a new tab", async ({ page, request, context }) => {
  const book = await novel(request);
  const long = Array.from({ length: 200 }, (_, i) => `Paragraph ${i + 1} of the long chapter, which goes on.`).join("\n\n");
  await addChapter(request, book.projectId, "The long one", long);
  await openWith(page, book, "3. The long one");
  await expect(reading(page)).toContainText("Paragraph 1 of");
  const scroller = pane(page).locator(".cm-scroller");
  await scroller.evaluate((el) => { el.scrollTop = 4000; });
  const topLine = () => scroller.evaluate((el) => {
    const top = el.getBoundingClientRect().top;
    return [...el.querySelectorAll(".cm-line")].find((line) => line.textContent && line.getBoundingClientRect().bottom > top + 1)?.textContent;
  });
  // The editor draws the lines scrolled to a moment later: wait until the top one settles.
  let before: string | null | undefined;
  await expect.poll(async () => {
    const last = before;
    before = await topLine();
    return Boolean(before) && before === last && !before!.includes("Paragraph 1 of");
  }).toBe(true);

  await openFromList(page, "The house");
  await expect(page.locator(".page-title")).toHaveText("The house");
  await expect(page.getByRole("complementary", { name: "Reference: Chapter 3, The long one" })).toBeVisible();
  await expect.poll(topLine).toBe(before);
  await expect(picker(page)).not.toBeFocused();

  // Out of Write and back.
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: "Corkboard" }).click();
  await expect(pane(page)).toHaveCount(0);
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: "Write" }).click();
  await expect.poll(topLine).toBe(before);

  await page.reload();
  await expect(reading(page)).toContainText("Paragraph 1 of");
  await expect(page.locator(".page-title")).toHaveText("The house");
  await expect(picker(page)).not.toBeFocused();

  const other = await context.newPage();
  await openChapter(other, book);
  await expect(pane(other)).toHaveCount(0);

  // Closed, it remembers what it had.
  await toggleReference(page);
  await expect(pane(page)).toHaveCount(0);
  await toggleReference(page);
  await expect(reading(page)).toContainText("Paragraph 1 of");
});

test("shows the last saved copy of the chapter being written, and its unsaved writing once it's left", async ({ page, request }) => {
  const book = await novel(request);
  await openWith(page, book, "2. The house");
  await expect(reading(page)).toHaveText(HOUSE);
  await pane(page).getByRole("button", { name: "Open in Write" }).click();
  await expect(page.locator(".page-title")).toHaveText("The house");
  await expect(note(page)).toHaveText("You're writing in this chapter. This is the last saved copy.");
  await expect(pane(page).getByRole("button", { name: "Open in Write" })).toHaveCount(0);

  // Saves are held, so what's typed stays unsaved.
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route(`**/api/chapters/${book.house}`, async (route) => {
    if (route.request().method() === "PUT") await held;
    await route.continue();
  });
  await type(page, " It was cold.");
  await expect(saveState(page)).toHaveText("Saving");
  await expect(reading(page)).toHaveText(HOUSE);

  await openFromList(page, "Chapter 1");
  await expect(page.locator(".page-title")).toHaveText("Chapter 1");
  await expect(reading(page)).toHaveText(`${HOUSE} It was cold.`);
  await expect(note(page)).toHaveText("Includes writing not saved yet.");

  // The save finishes in the background, and the pane has the saved text.
  release();
  await expect(note(page)).toHaveCount(0);
  await expect(reading(page)).toHaveText(`${HOUSE} It was cold.`);
  expect((await serverChapter(request, book.house)).content).toBe(`${HOUSE} It was cold.`);
});

test("follows each save of the chapter being written", async ({ page, request }) => {
  const book = await novel(request);
  await openWith(page, book, "1. Chapter 1");
  await expect(page.getByRole("complementary", { name: "Reference: Chapter 1", exact: true })).toBeVisible();
  await type(page, " Rain.");
  await expect(reading(page)).toHaveText("It was a dark night. Rain.");
  await type(page, " Wind.");
  await expect(reading(page)).toHaveText("It was a dark night. Rain. Wind.");
});

test("keeps the last choice when another chapter is still loading", async ({ page, request }) => {
  const book = await novel(request);
  const slow = await addChapter(request, book.projectId, "The slow one", "Slow text.");
  await openChapter(page, book);
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  let answered!: () => void;
  const done = new Promise<void>((resolve) => { answered = resolve; });
  await page.route(`**/api/chapters/${slow}`, async (route) => {
    await held;
    await route.continue();
    answered();
  });
  await toggleReference(page);
  await picker(page).selectOption({ label: "3. The slow one" });
  await expect(pane(page).getByText("Opening chapter…")).toBeVisible();
  await picker(page).selectOption({ label: "2. The house" });
  await expect(reading(page)).toHaveText(HOUSE);
  const response = page.waitForResponse(`**/api/chapters/${slow}`);
  release();
  await done;
  await (await response).finished();
  await expect(reading(page)).toHaveText(HOUSE);
  await expect(picker(page)).toHaveValue(`chapter:${book.house}`);
});

test("says when its chapter is deleted, and brings it back when it's restored", async ({ page, request }) => {
  const book = await novel(request);
  await openWith(page, book, "2. The house");
  await expect(reading(page)).toHaveText(HOUSE);
  page.once("dialog", (dialog) => void dialog.accept());
  const menu = page.locator(".chapter-actions").filter({ has: page.locator('summary[aria-label="Actions for The house"]') });
  await menu.locator("summary").click();
  await menu.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(pane(page).getByText("This chapter was deleted. Choose something else.")).toBeVisible();
  await expect(reading(page)).toHaveCount(0);
  await expect(picker(page)).toHaveValue("");

  const trash = page.locator(".trash");
  await trash.getByText("Recently deleted (1)").click();
  await trash.getByRole("button", { name: "Restore The house" }).click();
  await expect(reading(page)).toHaveText(HOUSE);

  await picker(page).selectOption({ label: "Mara" });
  await expect(pane(page).getByText("Keeps the light.")).toBeVisible();
});

test("keeps an entry from its card, and opens links in the pane there", async ({ page, request }) => {
  const book = await novel(request, "[[The keeper]] ran.");
  await openChapter(page, book);
  await page.locator(".page .cm-wikilink:not(.cm-wikilink-missing)").click();
  const card = page.getByRole("complementary", { name: "Story Guide: Mara", exact: true });
  await card.getByRole("button", { name: "Keep open beside the page" }).click();
  await expect(card).toHaveCount(0);
  const mara = page.getByRole("complementary", { name: "Reference: Mara", exact: true });
  await expect(mara).toContainText("Also called The keeper");
  await expect(mara).toContainText("Keeps the light. Never sleeps.");
  await expect(picker(page)).toBeFocused();

  await picker(page).selectOption({ label: "2. The house" });
  await pane(page).locator(".cm-wikilink:not(.cm-wikilink-missing)").click();
  await expect(mara).toBeVisible();
  await expect(card).toHaveCount(0);
  await expect(picker(page)).toBeFocused();

  await mara.getByRole("button", { name: "Edit in the Story Guide" }).click();
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("Mara");
});

test("shows a series entry, and edits it in the series guide", async ({ page, request }) => {
  const book = await novel(request);
  const title = `Lamp cycle ${unique()}`;
  const list = (await (await request.post(`${API}/api/series`, { data: { title } })).json()) as { id: string; title: string }[];
  const series = list.find((s) => s.title === title)!;
  expect((await request.put(`${API}/api/projects/${book.projectId}/series`, { data: { series_id: series.id } })).ok()).toBe(true);
  expect((await request.post(`${API}/api/series/${series.id}/entries`, { data: { kind: "place", name: "Saltmarsh", body: "Always wet." } })).ok()).toBe(true);
  await openWith(page, book, "Saltmarsh");
  await expect(pane(page)).toContainText(`From the series “${title}” Story Guide`);
  await page.reload();
  await expect(pane(page)).toContainText("Always wet.");
  await pane(page).getByRole("button", { name: "Edit in the series guide" }).click();
  await expect(page.getByRole("heading", { name: `${title}: Story Guide` })).toBeVisible();
});

test("an AI draft side by side takes the space and gives it back", async ({ page, request }) => {
  const book = await novel(request);
  const call = await connectClient();
  await call("edit_chapter", { chapter_id: book.chapterId, base_version: 1, edits: [{ old_text: "dark", new_text: "very dark" }] });
  await openWith(page, book, "2. The house");
  await expect(reading(page)).toHaveText(HOUSE);

  await page.getByRole("button", { name: "Review draft" }).click();
  const draft = page.getByRole("complementary", { name: /^AI draft of / });
  // In the tray it lies over the reference, and Escape closes only the draft.
  await expect(draft).toBeVisible();
  await expect(pane(page)).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(draft).toHaveCount(0);
  await expect(pane(page)).toBeVisible();

  await page.getByRole("button", { name: "Review draft" }).click();
  await page.getByRole("button", { name: "Side by side" }).click();
  await expect(pane(page)).toHaveCount(0);
  await expect(draft).toBeVisible();
  await page.getByRole("button", { name: "Close AI draft" }).click();
  await expect(draft).toHaveCount(0);
  await expect(reading(page)).toHaveText(HOUSE);
  await expect(picker(page)).not.toBeFocused();
});

test("opens a chapter from this device when offline, and says when it can't", async ({ page, request, context }) => {
  const book = await novel(request);
  const missing = await addChapter(request, book.projectId, "The missing one", "Never downloaded.");
  await page.route(`**/api/chapters/${missing}`, (route) => route.abort());
  await openChapter(page, book);
  await expect.poll(() => page.evaluate((id) => new Promise((resolve) => {
    const open = indexedDB.open("lantern");
    open.onsuccess = () => {
      const get = open.result.transaction("chapters").objectStore("chapters").get(id);
      get.onsuccess = () => { open.result.close(); resolve(Boolean(get.result)); };
    };
  }), book.house)).toBe(true);

  await context.setOffline(true);
  await toggleReference(page);
  await picker(page).selectOption({ label: "2. The house" });
  await expect(reading(page)).toHaveText(HOUSE);
  await picker(page).selectOption({ label: "3. The missing one" });
  await expect(pane(page).getByRole("alert")).toContainText("This chapter didn't open. Check your connection, then try again.");

  await context.setOffline(false);
  await page.unroute(`**/api/chapters/${missing}`);
  await pane(page).getByRole("button", { name: "Try again" }).click();
  await expect(reading(page)).toHaveText("Never downloaded.");
});

test("shows writing made offline in a chapter that's been left, until it's saved", async ({ page, request, context }) => {
  const book = await novel(request);
  await openWith(page, book, "1. Chapter 1");
  await expect(reading(page)).toHaveText("It was a dark night.");
  await context.setOffline(true);
  await type(page, " Offline words.");
  await expect(saveState(page)).toContainText("Offline");
  await openFromList(page, "The house");
  await expect(page.locator(".page-title")).toHaveText("The house");
  await expect(reading(page)).toHaveText("It was a dark night. Offline words.");
  await expect(note(page)).toHaveText("Includes writing not saved yet.");

  await context.setOffline(false);
  await expect(note(page)).toHaveCount(0, { timeout: 15_000 });
  await expect(reading(page)).toHaveText("It was a dark night. Offline words.");
  expect((await serverChapter(request, book.chapterId)).content).toBe("It was a dark night. Offline words.");
});

test("steps aside in a narrow window and in Focus mode, and isn't offered on a phone", async ({ page, request }) => {
  const book = await novel(request);
  await openWith(page, book, "2. The house");
  await expect(reading(page)).toHaveText(HOUSE);

  await page.setViewportSize({ width: 1024, height: 800 });
  await expect(pane(page)).toHaveCount(0);
  const item = await toolsItem(page);
  await expect(item).toBeDisabled();
  await expect(item).toHaveAttribute("title", "Reference needs a wider window");
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(pane(page)).toHaveCount(0);
  await page.locator(".desk-more > summary", { hasText: "More" }).click();
  await expect(page.locator(".desk-more-menu").getByRole("button", { name: "Cuts", exact: true })).toBeVisible();
  await expect(page.locator(".desk-more-menu").getByRole("button", { name: "Reference", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1025, height: 800 });
  await expect(reading(page)).toHaveText(HOUSE);

  // Last, as the browser goes full screen for Focus mode and can't be resized until it's out of it.
  await chapterText(page).click();
  await page.keyboard.press("Control+Alt+KeyF");
  await expect(page.locator(".workspace")).toHaveClass(/focus-mode/);
  await expect(pane(page)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.locator(".workspace")).not.toHaveClass(/focus-mode/);
  await expect(reading(page)).toHaveText(HOUSE);
});

test("one Escape closes one thing, and only from inside the pane", async ({ page, request }) => {
  const book = await novel(request, "[[Mara]] ran.");
  await openWith(page, book, "2. The house");
  await expect(reading(page)).toHaveText(HOUSE);

  // From the page, nothing.
  await chapterText(page).click({ position: { x: 200, y: 200 } });
  await page.keyboard.press("Escape");
  await expect(pane(page)).toBeVisible();

  // The find bar first, then the pane.
  await reading(page).click({ position: { x: 100, y: 100 } });
  await page.keyboard.press("ControlOrMeta+F");
  const find = pane(page).locator(".cm-search");
  await expect(find).toBeVisible();
  await page.keyboard.type("lane");
  await expect(pane(page).locator(".cm-searchMatch")).toHaveText("lane");
  await page.keyboard.press("Escape");
  await expect(find).toHaveCount(0);
  await expect(pane(page)).toBeVisible();

  // A panel over the pane goes before it.
  const tools = page.locator(".desk-more > summary", { hasText: "Tools" });
  for (const [name, panel] of [["History", "History"], ["Notes", "Notes"], ["Check", "Check"]]) {
    await tools.click();
    await page.locator(".desk-more-menu").getByRole("button", { name, exact: true }).click();
    const open = page.locator("aside.history:not(.reference)");
    await expect(open, panel).toHaveCount(1);
    // On top, not underneath.
    const box = (await open.boundingBox())!;
    expect(await page.evaluate(([x, y]) => Boolean(document.elementFromPoint(x, y)?.closest("aside.history:not(.reference)")), [box.x + box.width / 2, box.y + box.height / 2])).toBe(true);
    await picker(page).focus();
    await page.keyboard.press("Escape");
    await expect(open).toHaveCount(0);
    await expect(pane(page)).toBeVisible();
  }

  await picker(page).focus();
  await page.keyboard.press("Escape");
  await expect(pane(page)).toHaveCount(0);
  await expect(chapterText(page)).toBeFocused();
});

// ---------- Swap (step 2) ----------

const swapButton = (page: Page) => pane(page).getByRole("button", { name: "Swap", exact: true });

/** Long enough to scroll, in paragraphs that wrap differently in the page and the pane. */
const longText = (name: string) => Array.from({ length: 120 }, (_, i) =>
  `${name} ${i + 1} begins. ${"The rain went on over the harbour and the lamps along the wall. ".repeat(3 + (i % 4))}`.trim()).join("\n\n");

/** The first paragraph in sight, in the page (under the desk bar) or the pane. */
const topOf = (page: Page, where: "page" | "pane") => page.evaluate((where) => {
  const top = where === "page"
    ? document.querySelector(".desk-bar")!.getBoundingClientRect().bottom
    : document.querySelector(".reference .cm-scroller")!.getBoundingClientRect().top;
  const lines = [...document.querySelectorAll(where === "page" ? ".page .cm-line" : ".reference .cm-line")];
  return lines.find((line) => line.textContent && line.getBoundingClientRect().bottom > top + 12)?.textContent?.split(" begins")[0];
}, where);

const scrollOf = (page: Page, where: "page" | "pane") =>
  page.locator(where === "page" ? ".desk" : ".reference .cm-scroller").evaluate((el) => el.scrollTop);

/** How far a paragraph is below the top of what can be read, in pixels. */
const offsetOf = (page: Page, where: "page" | "pane", paragraph: string) => page.evaluate(([where, paragraph]) => {
  const top = where === "page"
    ? document.querySelector(".desk-bar")!.getBoundingClientRect().bottom
    : document.querySelector(".reference .cm-scroller")!.getBoundingClientRect().top;
  const lines = [...document.querySelectorAll(where === "page" ? ".page .cm-line" : ".reference .cm-line")];
  const line = lines.find((line) => line.textContent?.startsWith(`${paragraph} begins`));
  return line ? line.getBoundingClientRect().top - top : NaN;
}, [where, paragraph]);

/** Scroll the page or the pane, and wait until what's drawn settles. */
async function scrollTo(page: Page, where: "page" | "pane", top: number): Promise<string> {
  // As the writer would, so the page knows it's them.
  const box = (await (where === "page" ? page.locator(".page") : reading(page)).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, 450);
  await page.mouse.wheel(0, 1);
  await page.locator(where === "page" ? ".desk" : ".reference .cm-scroller").evaluate((el, top) => { el.scrollTop = top; }, top);
  let last: string | undefined;
  await expect.poll(async () => {
    const before = last;
    last = await topOf(page, where);
    return last !== undefined && last === before;
  }).toBe(true);
  return last!;
}

const caretParagraph = (page: Page) => page.evaluate(() => {
  const node = getSelection()?.focusNode;
  const line = (node instanceof Element ? node : node?.parentElement)?.closest(".page .cm-line");
  return line?.textContent?.split(" begins")[0];
});

/** A novel with two long chapters, the second in the pane. */
async function twoLong(page: Page, request: APIRequestContext) {
  const book = await newChapter(request, longText("Ash"));
  const other = await addChapter(request, book.projectId, "The birches", longText("Birch"));
  await openWith(page, book, "2. The birches");
  await expect(reading(page)).toContainText("Birch 1 begins");
  return { ...book, other };
}

test("swaps the two chapters, and unsaved writing is kept and saved", async ({ page, request }) => {
  const book = await novel(request);
  await openWith(page, book, "2. The house");
  await expect(reading(page)).toHaveText(HOUSE);

  // Saves are held, so what's typed is still unsaved at the swap.
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route(`**/api/chapters/${book.chapterId}`, async (route) => {
    if (route.request().method() === "PUT") await held;
    await route.continue();
  });
  await type(page, " Rain came.");
  await swapButton(page).click();

  await expect(page.locator(".page-title")).toHaveText("The house");
  await expect(chapterText(page)).toContainText(HOUSE);
  await expect(page.getByRole("complementary", { name: "Reference: Chapter 1", exact: true })).toBeVisible();
  await expect(reading(page)).toHaveText("It was a dark night. Rain came.");
  await expect(note(page)).toHaveText("Includes writing not saved yet.");

  // The keyboard is in the chapter to write in, and that is saved as usual.
  await expect(chapterText(page)).toBeFocused();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(" It was cold.");
  await expect.poll(async () => (await serverChapter(request, book.house)).content).toBe(`${HOUSE} It was cold.`);

  release();
  await expect(note(page)).toHaveCount(0);
  await expect(reading(page)).toHaveText("It was a dark night. Rain came.");
  expect((await serverChapter(request, book.chapterId)).content).toBe("It was a dark night. Rain came.");

  await swapButton(page).click();
  await expect(page.locator(".page-title")).toHaveText("Chapter 1");
  await expect(chapterText(page)).toContainText("It was a dark night. Rain came.");
  await expect(reading(page)).toHaveText(`${HOUSE} It was cold.`);
  await expect(saveState(page)).toHaveText("Saved");
  expect((await serverChapter(request, book.house)).content).toBe(`${HOUSE} It was cold.`);
});

test("a swap opens both chapters where they were, and swapping back returns to both places", async ({ page, request }) => {
  await twoLong(page, request);
  const ash = await scrollTo(page, "page", 5000);
  const birch = await scrollTo(page, "pane", 7000);
  expect([ash, birch]).not.toContain("Ash 1");
  // A caret in sight, a few lines down.
  const box = (await chapterText(page).boundingBox())!;
  await page.mouse.click(box.x + 120, 500);
  const written = await caretParagraph(page);
  expect(written).toMatch(/^Ash \d+$/);
  const places = async () => ({ page: await offsetOf(page, "page", ash), pane: await offsetOf(page, "pane", birch) });
  const before = await places();

  await swapButton(page).click();
  await expect(page.locator(".page-title")).toHaveText("The birches");
  await expect.poll(() => topOf(page, "page")).toBe(birch);
  await expect.poll(() => topOf(page, "pane")).toBe(ash);
  // It had no caret, so writing starts at what was being read.
  await expect(chapterText(page)).toBeFocused();
  expect(await caretParagraph(page)).toBe(birch);

  // Back and forth: each is within a line of where it was, and doesn't creep.
  await swapButton(page).click();
  await expect(page.locator(".page-title")).toHaveText("Chapter 1");
  await expect.poll(() => topOf(page, "page")).toBe(ash);
  await expect.poll(() => topOf(page, "pane")).toBe(birch);
  await expect(chapterText(page)).toBeFocused();
  expect(await caretParagraph(page)).toBe(written);
  await expect.poll(async () => Math.abs((await places()).page - before.page)).toBeLessThan(40);
  await expect.poll(async () => Math.abs((await places()).pane - before.pane)).toBeLessThan(40);
  const after = await places();
  for (const title of ["The birches", "Chapter 1", "The birches", "Chapter 1"]) {
    await swapButton(page).click();
    await expect(page.locator(".page-title")).toHaveText(title);
    await expect(chapterText(page)).toBeFocused();
  }
  await expect.poll(async () => Math.abs((await places()).page - after.page)).toBeLessThan(3);
  await expect.poll(async () => Math.abs((await places()).pane - after.pane)).toBeLessThan(3);
  expect(await caretParagraph(page)).toBe(written);
});

test("a swap keeps the end and the beginning of a chapter, and follows a pane that's been scrolled", async ({ page, request }) => {
  await twoLong(page, request);
  const end = await scrollTo(page, "page", 1_000_000);
  const pageEnd = await offsetOf(page, "page", end);
  await swapButton(page).click();
  // The pane was at its beginning, so the page shows the chapter's title.
  await expect(page.locator(".page-title")).toHaveText("The birches");
  await expect(chapterText(page)).toBeFocused();
  await expect.poll(() => scrollOf(page, "page")).toBe(0);
  await expect(reading(page)).toContainText("Ash 120 begins");
  // The pane can't scroll as far as the page does, and still gives the place back.
  await swapButton(page).click();
  await expect(page.locator(".page-title")).toHaveText("Chapter 1");
  await expect.poll(() => topOf(page, "page")).toBe(end);
  await expect.poll(async () => Math.abs((await offsetOf(page, "page", end)) - pageEnd)).toBeLessThan(40);
  await expect.poll(() => scrollOf(page, "pane")).toBe(0);

  await swapButton(page).click();
  await expect(page.locator(".page-title")).toHaveText("The birches");
  await expect(chapterText(page)).toBeFocused();
  const read = await scrollTo(page, "pane", 3000);
  await swapButton(page).click();
  await expect.poll(() => topOf(page, "page")).toBe(read);
  await expect(chapterText(page)).toBeFocused();
  expect(await caretParagraph(page)).toBe(read);
});

test("the chapter moved into the pane keeps its place when its writing is saved", async ({ page, request }) => {
  const book = await twoLong(page, request);
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route(`**/api/chapters/${book.chapterId}`, async (route) => {
    if (route.request().method() === "PUT") await held;
    await route.continue();
  });
  const ash = await scrollTo(page, "page", 5000);
  const box = (await chapterText(page).boundingBox())!;
  await page.mouse.click(box.x + 120, 500);
  await page.keyboard.type("LIGHTHOUSE ");
  await swapButton(page).click();
  await expect(note(page)).toHaveText("Includes writing not saved yet.");
  await expect.poll(() => topOf(page, "pane")).toBe(ash);
  await expect(reading(page)).toContainText("LIGHTHOUSE");
  release();
  await expect(note(page)).toHaveCount(0);
  expect((await serverChapter(request, book.chapterId)).content).toContain("LIGHTHOUSE");
  expect(await topOf(page, "pane")).toBe(ash);
  await swapButton(page).click();
  await expect.poll(() => topOf(page, "page")).toBe(ash);
  await expect(chapterText(page)).toBeFocused();
  await page.keyboard.type("keeper ");
  await expect(chapterText(page)).toContainText("LIGHTHOUSE keeper ");
});

test("swaps offline between chapters on this device, and saves both once back online", async ({ page, request, context }) => {
  const book = await novel(request);
  const missing = await addChapter(request, book.projectId, "The missing one", "Never downloaded.");
  await page.route(`**/api/chapters/${missing}`, (route) => route.abort());
  await openWith(page, book, "2. The house");
  await expect(reading(page)).toHaveText(HOUSE);
  await context.setOffline(true);
  await type(page, " Offline words.");
  await swapButton(page).click();
  await expect(chapterText(page)).toContainText(HOUSE);
  await expect(reading(page)).toHaveText("It was a dark night. Offline words.");
  await expect(note(page)).toHaveText("Includes writing not saved yet.");
  await expect(chapterText(page)).toBeFocused();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(" More offline.");
  await swapButton(page).click();
  await expect(chapterText(page)).toContainText("It was a dark night. Offline words.");
  await expect(reading(page)).toHaveText(`${HOUSE} More offline.`);

  // A chapter that can't be read here isn't put in Write.
  await picker(page).selectOption({ label: "3. The missing one" });
  await expect(pane(page).getByRole("alert")).toContainText("This chapter didn't open.");
  await expect(swapButton(page)).toBeDisabled();

  await context.setOffline(false);
  await expect.poll(async () => (await serverChapter(request, book.chapterId)).content, { timeout: 20_000 }).toBe("It was a dark night. Offline words.");
  await expect.poll(async () => (await serverChapter(request, book.house)).content, { timeout: 20_000 }).toBe(`${HOUSE} More offline.`);
});

test("offers Swap only for another chapter, and works from the keyboard", async ({ page, request }) => {
  const book = await novel(request);
  await openWith(page, book, "Mara");
  await expect(pane(page).getByRole("button", { name: "Edit in the Story Guide" })).toBeVisible();
  await expect(swapButton(page)).toHaveCount(0);
  await picker(page).selectOption({ label: "1. Chapter 1" });
  await expect(note(page)).toBeVisible();
  await expect(swapButton(page)).toHaveCount(0);
  await picker(page).selectOption({ label: "2. The house" });
  await expect(swapButton(page)).toBeEnabled();
  await swapButton(page).press("Enter");
  await expect(page.locator(".page-title")).toHaveText("The house");
  await expect(chapterText(page)).toBeFocused();
  await expect(chapterText(page)).toContainText(HOUSE);
  await expect(picker(page)).toHaveValue(`chapter:${book.chapterId}`);
  await page.reload();
  await expect(page.locator(".page-title")).toHaveText("The house");
  await expect(reading(page)).toHaveText("It was a dark night.");
});

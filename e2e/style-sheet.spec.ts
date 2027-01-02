import { readFile } from "node:fs/promises";
import { strFromU8, unzipSync } from "fflate";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, newChapter, openChapter, type Chapter } from "./lantern";

const SECRET = "Secretly the heir.";

async function entry(request: APIRequestContext, projectId: string, data: object) {
  const res = await request.post(`${API}/api/projects/${projectId}/bible`, { data });
  expect(res.ok()).toBe(true);
  return res.json();
}

/** A novel whose book names two people and a place, one person by a name that gives her away. */
async function novel(request: APIRequestContext): Promise<Chapter> {
  const chapter = await newChapter(request, "Mara met Tom at the Harbour. The Nightjar sang of glimmerfish.");
  await entry(request, chapter.projectId, { kind: "character", name: "Mara Hale", aliases: ["Mara", "Nightjar"], body: SECRET, born: "12 May 1872" });
  await entry(request, chapter.projectId, { kind: "character", name: "Tom", body: SECRET });
  await entry(request, chapter.projectId, { kind: "place", name: "The Harbour", body: SECRET });
  await entry(request, chapter.projectId, { kind: "thing", name: "Unused map", body: SECRET });
  const words = await request.post(`${API}/api/projects/${chapter.projectId}/grammar`, { data: { words: ["glimmerfish", "Nightjar"] } });
  expect(words.ok()).toBe(true);
  return chapter;
}

async function openSheet(page: Page) {
  await page.locator(".desk-more > summary").filter({ hasText: /^More/ }).click();
  await page.getByRole("button", { name: "Export", exact: true }).click();
  await page.getByRole("button", { name: "Style sheet", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: /Style sheet for/ });
  await expect(dialog.getByRole("group", { name: "People" })).toBeVisible();
  return dialog;
}

const stored = async (request: APIRequestContext, { projectId }: Chapter) =>
  (await request.get(`${API}/api/projects/${projectId}/style-sheet`)).json();

async function saveWord(page: Page): Promise<{ text: string; xml: string; name: string }> {
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "Save as Word" }).click();
  const download = await downloading;
  const zip = unzipSync(await readFile((await download.path())!));
  const xml = strFromU8(zip["word/document.xml"]);
  return { xml, name: download.suggestedFilename(), text: xml.replace(/<\/w:p>/g, "\n").replace(/<[^>]+>/g, "") };
}

test("leaves out an unticked name, keeps rules, and saves a Word file with nothing private in it", async ({ page, request }) => {
  const chapter = await novel(request);
  await openChapter(page, chapter);
  let dialog = await openSheet(page);
  await expect(dialog.getByText("1 Story Guide entry isn't mentioned in the book")).toBeVisible();

  await dialog.getByRole("group", { name: "Other names for Mara Hale" }).getByRole("checkbox", { name: "Nightjar" }).uncheck();
  await dialog.getByRole("checkbox", { name: "Tom" }).uncheck();
  await dialog.getByRole("textbox", { name: "Rules" }).fill("No comma before *too*.\nThoughts in italics.");
  await expect.poll(async () => (await stored(request, chapter)).rules).toContain("Thoughts in italics.");

  const word = await saveWord(page);
  expect(word.name).toMatch(/ – Style sheet\.docx$/);
  const lines = word.text.split("\n");
  for (const line of ["General", "People", "Mara Hale, also Mara. First in “Chapter 1”", "Places", "The Harbour. First in “Chapter 1”",
    "Other words", "glimmerfish", "Rules", "No comma before too.", "Thoughts in italics."]) expect(lines).toContain(line);
  expect(word.xml).toContain('w:val="Heading1"');
  expect(word.text).not.toMatch(/Nightjar|Tom|Secretly|1872|Unused|Things/);

  // Closing and opening again brings the ticks and rules back, on a fresh page too.
  await page.reload();
  dialog = await openSheet(page);
  await expect(dialog.getByRole("checkbox", { name: "Tom" })).not.toBeChecked();
  await expect(dialog.getByRole("checkbox", { name: "Nightjar" })).not.toBeChecked();
  await expect(dialog.getByRole("textbox", { name: "Rules" })).toHaveValue("No comma before *too*.\nThoughts in italics.");

  const downloading = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Save as Markdown" }).click();
  const markdown = await readFile((await (await downloading).path())!, "utf8");
  expect(markdown).toContain("- **Mara Hale**, also Mara. First in “Chapter 1”");
  expect(markdown).not.toMatch(/Nightjar|Tom|Secretly|1872/);
});

test("copies the sheet, and saves a tick made just before closing", async ({ page, request, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const chapter = await novel(request);
  await openChapter(page, chapter);
  const dialog = await openSheet(page);
  await dialog.getByRole("button", { name: "Copy" }).click();
  await expect(dialog.getByText("Copied.")).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain("People\nMara Hale, also Mara, Nightjar. First in “Chapter 1”\nTom");
  expect(copied).not.toContain(SECRET);

  await dialog.getByRole("checkbox", { name: "Tom" }).uncheck();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect((await stored(request, chapter)).hidden).toHaveLength(1);
});

test("makes a sheet offline with the names left out before, and doesn't let them change", async ({ page, request, context }) => {
  const chapter = await novel(request);
  await openChapter(page, chapter);
  let dialog = await openSheet(page);
  await dialog.getByRole("checkbox", { name: "Tom" }).uncheck();
  await expect.poll(async () => (await stored(request, chapter)).version).toBe(1);
  await dialog.getByRole("button", { name: "Back to Export" }).click();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();

  await context.setOffline(true);
  dialog = await openSheet(page);
  await expect(dialog.getByText("Offline: made from what this device has.")).toBeVisible();
  await expect(dialog.getByRole("checkbox", { name: "Tom" })).not.toBeChecked();
  await expect(dialog.getByRole("checkbox", { name: "Tom" })).toBeDisabled();
  await expect(dialog.getByRole("textbox", { name: "Rules" })).not.toBeEditable();
  expect((await saveWord(page)).text).not.toContain("Tom");

  await context.setOffline(false);
  await expect(dialog.getByRole("checkbox", { name: "Tom" })).toBeEnabled();
});

test("keeps the writer's text when the sheet changed on another device, and fits a phone", async ({ page, request }) => {
  const chapter = await novel(request);
  await page.setViewportSize({ width: 390, height: 844 });
  await openChapter(page, chapter);
  const dialog = await openSheet(page);
  expect((await request.put(`${API}/api/projects/${chapter.projectId}/style-sheet`, {
    data: { rules: "Theirs.", hidden: [], baseVersion: 0 },
  })).ok()).toBe(true);
  await dialog.getByRole("textbox", { name: "Rules" }).fill("Mine.");
  await expect(dialog.getByRole("alert")).toContainText("changed on another device");
  await expect(dialog.getByRole("textbox", { name: "Rules" })).toHaveValue("Mine.");
  expect((await saveWord(page)).text).toContain("Mine.");
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().width <= 390)).toBe(true);
  page.once("dialog", (confirmation) => confirmation.accept());
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect((await stored(request, chapter)).rules).toBe("Theirs.");
});

test("has the spellings chosen, and opens Spellings to decide the rest", async ({ page, request }) => {
  const chapter = await newChapter(request, "The grey sea. A gray day, and a grey sky. She drank in the café. A cafe stood open. Theatre or theater?");
  const keep = async (pair: string, kept: string | null) =>
    expect((await request.put(`${API}/api/projects/${chapter.projectId}/spellings`, { data: { pair, keep: kept } })).ok()).toBe(true);
  await keep("gray\ngrey", "grey");
  await openChapter(page, chapter);
  const open = async () => {
    await page.locator(".desk-more > summary").filter({ hasText: /^More/ }).click();
    await page.getByRole("button", { name: "Export", exact: true }).click();
    await page.getByRole("button", { name: "Style sheet", exact: true }).click();
    return page.getByRole("dialog", { name: /Style sheet for/ });
  };
  let dialog = await open();
  await expect(dialog.getByRole("region", { name: "Spellings" }).getByRole("listitem")).toHaveText(["grey, not gray"]);
  await expect(dialog.getByText("2 words are spelled two ways.")).toBeVisible();
  // It can be saved with words still to decide.
  expect((await saveWord(page)).text).toContain("Spellings\ngrey, not gray");

  // What was typed just before is saved, and Spellings opens with the words already found.
  await dialog.getByRole("textbox", { name: "Rules" }).fill("No comma before too.");
  await dialog.getByRole("button", { name: "Decide them" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect((await stored(request, chapter)).rules).toBe("No comma before too.");
  const spellings = page.getByRole("region", { name: "Spellings", exact: true });
  await expect(spellings.getByRole("heading", { name: "Spellings", exact: true })).toBeFocused();
  await expect(spellings.getByRole("heading", { name: "Spellings", exact: true })).toBeInViewport();
  const rows = spellings.getByRole("region", { name: "To decide" }).locator(".book-row");
  await expect(rows).toHaveCount(2);
  await rows.filter({ hasText: "theatre" }).getByRole("button").click();
  await rows.getByRole("button", { name: "Keep theatre" }).click();
  await expect(rows).toHaveCount(1);

  // From Analytics itself it opens there again.
  dialog = await open();
  await expect(dialog.getByRole("region", { name: "Spellings" }).getByRole("listitem")).toHaveText(["grey, not gray", "theatre, not theater"]);
  await expect(dialog.getByText("1 word is spelled two ways.")).toBeVisible();
  await dialog.getByRole("button", { name: "Decide it" }).click();
  await expect(spellings.getByRole("heading", { name: "Spellings", exact: true })).toBeFocused();
  await expect(rows).toHaveCount(1);

  await keep("cafe\ncafé", null);
  dialog = await open();
  await expect(dialog.getByRole("region", { name: "Spellings" }).getByRole("listitem")).toHaveText(["cafe or café", "grey, not gray", "theatre, not theater"]);
  await expect(dialog.getByText(/spelled two ways/)).toHaveCount(0);
});

test("doesn't take its own save for another device's when the answer is lost", async ({ page, request }) => {
  const chapter = await novel(request);
  await openChapter(page, chapter);
  const dialog = await openSheet(page);
  let lost = 0;
  await page.route("**/style-sheet", async (route) => {
    if (route.request().method() !== "PUT" || lost) return route.continue();
    lost++;
    await route.fetch();
    await route.abort();
  });
  await dialog.getByRole("textbox", { name: "Rules" }).fill("One.");
  await expect(dialog.getByRole("alert")).toContainText("isn't saved");
  expect((await stored(request, chapter)).rules).toBe("One.");
  await dialog.getByRole("textbox", { name: "Rules" }).fill("One. Two.");
  await expect.poll(async () => (await stored(request, chapter)).rules).toBe("One. Two.");
  await expect(dialog.getByRole("alert")).toHaveCount(0);
});

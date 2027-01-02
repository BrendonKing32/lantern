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

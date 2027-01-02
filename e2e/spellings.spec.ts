// Spellings in Analytics → Book: words the book spells two ways, and choosing one
// (docs/design/spellings.md), against the real Worker.
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, newChapter, openChapter, saveState, serverChapter, typeAtEnd, type Chapter } from "./lantern";

const FIRST = "The grey sea and the grey sky.\n\n“A gray day,” said Mara. She drank in the café.\n\nThe [[Hall|grey hall]] stood.";
const SECOND = "Gray was the morning. A cafe stood open.";

const spellings = (page: Page) => page.getByRole("region", { name: "Spellings" });
const group = (page: Page, name: string) => spellings(page).getByRole("region", { name });
const choices = async (request: APIRequestContext, { projectId }: Chapter) => (await request.get(`${API}/api/projects/${projectId}/spellings`)).json();
const selection = (page: Page) => page.evaluate(() => window.getSelection()?.toString() ?? "");

async function openSpellings(page: Page) {
  await page.locator(".view-menu > summary").click();
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: "Analytics", exact: true }).click();
  await page.getByRole("tab", { name: "Book" }).click();
  return spellings(page);
}

async function twoChapters(request: APIRequestContext): Promise<Chapter> {
  const chapter = await newChapter(request, FIRST);
  const { id } = await (await request.post(`${API}/api/projects/${chapter.projectId}/chapters`, { data: { title: "The return" } })).json();
  expect((await request.put(`${API}/api/chapters/${id}`, { data: { content: SECOND, baseVersion: 0 } })).ok()).toBe(true);
  return chapter;
}

test("finds words spelled two ways, opens a use, and remembers which to keep", async ({ page, request }) => {
  const chapter = await twoChapters(request);
  await openChapter(page, chapter);
  const panel = await openSpellings(page);
  await panel.getByRole("button", { name: "Look for spellings" }).click();
  await expect(panel.getByRole("status")).toHaveText("2 words spelled two ways.");
  const rows = group(page, "To decide").locator(".book-row");
  await expect(rows).toHaveText(["cafe 1 time, café 1 time. Accents.", "gray 2 times, grey 3 times. US and UK spelling."]);

  // The rarer first, under its chapters, with the one in speech marked.
  await rows.nth(1).getByRole("button").click();
  const uses = rows.nth(1).locator(".habits-use");
  await expect(uses).toHaveText([
    "“A gray day,” said Mara. She drank in the café.In speech",
    "Gray was the morning. A cafe stood open.",
    "The grey sea and the grey sky.",
    "The grey sea and the grey sky.",
    "The grey hall stood.",
  ]);
  await uses.nth(1).click();
  await expect(page.locator(".cm-content")).toContainText("Gray was the morning");
  await expect.poll(() => selection(page)).toBe("Gray");

  // The list is still there on coming back, open at the same pair.
  await openSpellings(page);
  await expect(uses).toHaveCount(5);
  await rows.nth(1).getByRole("button", { name: "Keep grey" }).click();
  const against = group(page, "Against your choice").locator(".book-row");
  await expect(against).toContainText("You keep grey, not gray.");
  await expect(against.locator(".book-row-toggle")).toBeFocused();
  await expect(rows).toHaveCount(1);
  await rows.getByRole("button").click();
  await rows.getByRole("button", { name: "Both are right" }).click();
  await expect(group(page, "To decide")).toHaveCount(0);
  await expect(panel.getByText("Decided (1)")).toBeVisible();
  expect(await choices(request, chapter)).toEqual([{ pair: "cafe\ncafé", keep: null }, { pair: "gray\ngrey", keep: "grey" }]);

  // They're kept with the novel, so another device has them too.
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await openSpellings(page);
  await panel.getByText("Decided (2)").click();
  await expect(panel.locator(".spellings-decided li > span")).toHaveText(["cafe or café", "grey, not gray"]);
  await panel.getByRole("button", { name: "Look for spellings" }).click();
  await expect(against).toHaveText("gray 2 times, grey 3 times. US and UK spelling.");
  await panel.getByText("Decided (1)").waitFor();
  await panel.getByRole("button", { name: "Decide again: cafe or café" }).click();
  await expect(rows).toHaveText("cafe 1 time, café 1 time. Accents.");
  await expect(rows.getByRole("button")).toBeFocused();
  // Looking and choosing changed no text.
  expect((await serverChapter(request, chapter.chapterId)).content).toBe(FIRST);
});

test("looks offline, with writing not saved yet, and needs a connection to choose", async ({ page, context, request }) => {
  const chapter = await newChapter(request, "The grey sea.");
  await openChapter(page, chapter);
  let panel = await openSpellings(page);
  await panel.getByRole("button", { name: "Look for spellings" }).click();
  await expect(panel.getByRole("status")).toHaveText("No word is spelled two ways.");

  await page.locator(".view-menu > summary").click();
  await page.locator(".view-menu").getByRole("button", { name: "Write", exact: true }).click();
  await expect(page.locator(".cm-content")).toBeVisible();
  await context.setOffline(true);
  try {
    await typeAtEnd(page, " The gray sky.");
    await expect(saveState(page)).toHaveText(/^Offline/);
    panel = await openSpellings(page);
    await expect(panel.getByText("Chapters may have changed since these were compared.")).toBeVisible();
    await panel.getByRole("button", { name: "Look again" }).click();
    const row = group(page, "To decide").locator(".book-row");
    await expect(row).toHaveText("gray 1 time, grey 1 time. US and UK spelling.");
    await row.getByRole("button").click();
    await row.getByRole("button", { name: "Keep grey" }).click();
    await expect(panel.getByRole("alert")).toHaveText("Choosing a spelling needs a connection. Go online and try again.");
    await expect(row).toHaveCount(1);
  } finally {
    await context.setOffline(false);
  }
});

test("can be stopped, and compares nothing when a chapter can't be read", async ({ page, request }) => {
  const chapter = await twoChapters(request);
  let answer: "wait" | "fail" = "wait";
  await page.route(/\/api\/chapters\/[^/]+(\?.*)?$/, async (route) => {
    if (route.request().url().includes(chapter.chapterId)) return route.continue();
    while (answer === "wait") await new Promise((resolve) => setTimeout(resolve, 50));
    return route.abort().catch(() => {});
  });
  await openChapter(page, chapter);
  const panel = await openSpellings(page);
  await panel.getByRole("button", { name: "Look for spellings" }).click();
  await expect(panel.getByRole("status")).toHaveText("Reading 1 of 2 chapters…");
  await panel.getByRole("button", { name: "Stop" }).click();
  await expect(panel.getByRole("status")).toHaveText("Stopped. Nothing was compared.");
  answer = "fail";
  await panel.getByRole("button", { name: "Look for spellings" }).click();
  await expect(panel.getByRole("alert")).toHaveText("Couldn't read “The return”, so nothing was compared. Check your connection, then look again.");
  await expect(panel.locator(".book-row")).toHaveCount(0);
});

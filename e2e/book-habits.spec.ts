// Habits in Analytics → Book: phrases repeated across the book, words that crowd a chapter, and how
// chapters open and close (docs/design/book-habits.md), against the real Worker.
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, newChapter, openChapter, saveState, serverChapter, typeAtEnd, type Chapter } from "./lantern";

const FIRST = "Mara shook her head at the ferry.\n\n“I shook my head,” said Tom. “Then I shook my head again.”\n\nThe pilot shook his head, and [[Tom|the boy]] *shook* his head too.";
const SECOND = "Nobody had shook their head since Tuesday.";

const habits = (page: Page) => page.getByRole("region", { name: "Habits" });
const phrases = (page: Page) => habits(page).locator(".book-row");
const selection = (page: Page) => page.evaluate(() => window.getSelection()?.toString() ?? "");

/** Analytics opens at the tab used last, so coming back to Book needs no more than this. */
async function openAnalytics(page: Page) {
  await page.locator(".view-menu > summary").click();
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: "Analytics", exact: true }).click();
}

async function openHabits(page: Page) {
  await openAnalytics(page);
  await page.getByRole("tab", { name: "Book" }).click();
  return habits(page);
}

async function addChapter(request: APIRequestContext, { projectId }: Chapter, title: string, content: string): Promise<string> {
  const { id } = await (await request.post(`${API}/api/projects/${projectId}/chapters`, { data: { title } })).json();
  expect((await request.put(`${API}/api/chapters/${id}`, { data: { content, baseVersion: 0 } })).ok()).toBe(true);
  return id;
}

async function twoChapters(request: APIRequestContext): Promise<Chapter> {
  const chapter = await newChapter(request, FIRST);
  await addChapter(request, chapter, "The return", SECOND);
  return chapter;
}

const changed = (page: Page) => habits(page).getByText("Chapters may have changed since these were counted.");
/** Words that don't repeat, `n` of them, as sentences of ten. */
const filler = (n: number, tag: string) => Array.from({ length: n / 10 }, (_, i) =>
  `${Array.from({ length: 10 }, (_, j) => `${tag}${"abcdefghij"[j]}${i.toString(26).replace(/\d/g, (d) => "qrstuvwxyz"[+d])}q`).join(" ")}.`).join(" ");

test("finds a phrase across the book, opens its third use, ignores it and marks it again", async ({ page, request }) => {
  const chapter = await twoChapters(request);
  await openChapter(page, chapter);
  const panel = await openHabits(page);
  await expect(phrases(page)).toHaveCount(0);
  await panel.getByRole("button", { name: "Look for habits" }).click();
  await expect(phrases(page)).toHaveCount(1);
  await expect(phrases(page)).toContainText("shook his head: 4 times in 2 chapters");

  // With speech: 6 uses. Without it again: 4.
  await panel.getByLabel("Skip dialogue").uncheck();
  await expect(phrases(page).first()).toContainText("6 times in 2 chapters");
  await panel.getByLabel("Skip dialogue").check();
  await expect(phrases(page)).toContainText("4 times in 2 chapters");

  await phrases(page).getByRole("button", { name: /^shook his head/ }).click();
  const uses = phrases(page).locator(".habits-use");
  await expect(uses).toHaveText([
    "Mara shook her head at the ferry.",
    "The pilot shook his head, and the boy shook his head too.",
    "The pilot shook his head, and the boy shook his head too.",
    "Nobody had shook their head since Tuesday.",
  ]);
  await expect(phrases(page).getByRole("heading", { level: 5 }).last()).toHaveText("The return");
  await uses.nth(2).click();
  await expect(page.locator(".cm-content")).toBeVisible();
  // The second "shook his head" on the line, markup and all.
  await expect.poll(() => selection(page)).toMatch(/^\*?shook\*? his head$/);
  const before = await page.evaluate(() => {
    const range = window.getSelection()!.getRangeAt(0).cloneRange();
    range.setStart(document.querySelector(".cm-content")!, 0);
    return range.toString();
  });
  expect(before.match(/pilot shook his head/g)).toHaveLength(1);

  // The list is still there on coming back, open at the same phrase.
  await openHabits(page);
  await expect(uses).toHaveCount(4);
  await expect(changed(page)).toHaveCount(0);
  await panel.getByRole("button", { name: "Ignore: shook his head" }).click();
  await expect(phrases(page)).toHaveCount(0);
  await expect(panel.getByRole("status")).toHaveText("Every repeated phrase is ignored.");
  await expect(panel.getByRole("button", { name: "Look again" })).toBeFocused();
  // It's kept with the novel, so another device leaves it out too.
  expect((await (await request.get(`${API}/api/projects/${chapter.projectId}/prose-ignored`)).json()).phrases).toEqual(["shook their head"]);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await openHabits(page);
  await panel.getByText("Ignored (1)").click();
  await panel.getByRole("button", { name: "Look for habits" }).click();
  await expect(panel.getByRole("status")).toHaveText("Every repeated phrase is ignored.");
  await panel.getByRole("button", { name: "Mark again: shook his head" }).click();
  await expect(phrases(page)).toContainText("shook his head: 4 times in 2 chapters");
  await expect(panel.getByText(/^Ignored/)).toHaveCount(0);
  // Reading changed nothing.
  expect((await serverChapter(request, chapter.chapterId)).content).toBe(FIRST);
});

test("counts writing not saved yet, and says when nothing repeats", async ({ page, context, request }) => {
  const chapter = await newChapter(request, "She let out a breath. He let out a breath. They let out a breath.");
  await openChapter(page, chapter);
  let panel = await openHabits(page);
  await panel.getByRole("button", { name: "Look for habits" }).click();
  await expect(panel.getByRole("status")).toHaveText("No phrase of three words or more is used four times.");

  await page.locator(".view-menu > summary").click();
  await page.locator(".view-menu").getByRole("button", { name: "Write", exact: true }).click();
  await expect(page.locator(".cm-content")).toBeVisible();
  await context.setOffline(true);
  try {
    await typeAtEnd(page, " We let out a breath.");
    await expect(saveState(page)).toHaveText(/^Offline/);
    panel = await openHabits(page);
    await expect(changed(page)).toBeVisible();
    await expect(panel.getByRole("status")).toHaveText("No phrase of three words or more is used four times.");
    await panel.getByRole("button", { name: "Look again" }).click();
    await expect(changed(page)).toHaveCount(0);
    await expect(phrases(page)).toContainText("let out a breath: 4 times in 1 chapter");
    await panel.getByRole("button", { name: "Ignore: let out a breath" }).click();
    await expect(panel.getByRole("alert")).toHaveText("Ignoring a phrase needs a connection. Go online and try again.");
    await expect(phrases(page)).toHaveCount(1);
  } finally {
    await context.setOffline(false);
  }
});

test("can be stopped, and counts nothing when a chapter can't be read", async ({ page, request }) => {
  const chapter = await twoChapters(request);
  // The second chapter never reaches this device, until it's let through.
  let answer: "wait" | "fail" | "pass" = "wait";
  await page.route(/\/api\/chapters\/[^/]+(\?.*)?$/, async (route) => {
    if (route.request().url().includes(chapter.chapterId) || answer === "pass") return route.continue();
    if (answer === "fail") return route.abort();
    while (answer === "wait") await new Promise((resolve) => setTimeout(resolve, 50));
    return route.abort().catch(() => {});
  });
  await openChapter(page, chapter);
  const panel = await openHabits(page);
  await panel.getByRole("button", { name: "Look for habits" }).click();
  await expect(panel.getByRole("status")).toHaveText("Reading 1 of 2 chapters…");
  await panel.getByRole("button", { name: "Stop" }).click();
  await expect(panel.getByRole("status")).toHaveText("Stopped. Nothing was counted.");
  await expect(phrases(page)).toHaveCount(0);

  answer = "fail";
  await panel.getByRole("button", { name: "Look for habits" }).click();
  await expect(panel.getByRole("alert")).toHaveText("Couldn't read “The return”, so nothing was counted. Check your connection, then look again.");
  await expect(phrases(page)).toHaveCount(0);

  answer = "pass";
  await panel.getByRole("button", { name: "Look again" }).click();
  await expect(phrases(page)).toHaveCount(1);
});

test("opens a chapter at a word that crowds it, with Echoes on", async ({ page, request }) => {
  // The first two uses are far apart, so Echoes marks only the last five.
  const text = `The river rose. ${filler(200, "a")}\n\n${"The river, the rivers. ".repeat(2)}The river fell. ${filler(400, "b")}`;
  const chapter = await newChapter(request, text);
  await addChapter(request, chapter, "The return", `A river. ${filler(600, "c")}`);
  await openChapter(page, chapter);
  const panel = await openHabits(page);
  const crowded = panel.getByRole("region", { name: "Crowded words" });
  await panel.getByRole("button", { name: "Look for habits" }).click();
  await expect(crowded).toContainText("it needs 3 chapters with text");

  await addChapter(request, chapter, "The end", filler(600, "d"));
  await page.reload();
  await openHabits(page);
  await panel.getByRole("button", { name: "Look for habits" }).click();
  await expect(crowded.getByRole("heading", { level: 5 })).toHaveCount(1);
  const river = crowded.getByRole("button", { name: "river: 6 times here, 1 in the rest of the book" });
  await river.click();
  const bar = page.getByRole("region", { name: "Echoes" });
  await expect(bar).toContainText("5 marked");
  await expect.poll(() => selection(page)).toBe("river");
  // The second use, which is the first one marked.
  expect(await page.evaluate(() => window.getSelection()!.anchorNode!.parentElement!.closest(".cm-lens-word")?.textContent)).toBe("river");
  await expect(page.locator(".cm-lens-word").first()).toBeInViewport();

  // A word ignored in Echoes doesn't crowd a chapter.
  await bar.getByRole("button", { name: "Next", exact: true }).click();
  await bar.getByRole("button", { name: "Ignore", exact: true }).click();
  await expect(bar).toContainText("None in this chapter.");
  await openHabits(page);
  await expect(crowded).toContainText("Every crowded word is ignored in Echoes.");
  expect((await serverChapter(request, chapter.chapterId)).content).toBe(text);
});

test("shows how chapters open and close, marks those alike, and opens them there", async ({ page, request }) => {
  const chapter = await newChapter(request, "Mara woke late. No. She lit the lamp. No.");
  await addChapter(request, chapter, "The return", "“Go home,” said Tom.\n\nThe tide turned. “I can’t.”");
  await addChapter(request, chapter, "The end", "mara woke to rain. The lamp was out. No!");
  await openChapter(page, chapter);
  const panel = await openHabits(page);
  await panel.getByRole("button", { name: "Look for habits" }).click();
  const ends = panel.getByRole("region", { name: "Openings and endings" });
  await expect(ends).toContainText("1 of 3 chapters opens with speech, and 1 closes with it.");
  const rows = ends.getByRole("listitem");
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText(/Opens like “The end”.*Mara woke late\./);
  await expect(rows.nth(1)).toHaveText(/^The return“Go home,” said Tom\.$/);
  await expect(rows.nth(2)).toContainText("mara woke to rain.");

  await rows.nth(2).getByRole("button").click();
  await expect(page.locator(".page-title")).toHaveText("The end");
  await expect.poll(() => selection(page)).toBe("mara woke to rain.");

  await openHabits(page);
  await ends.getByRole("button", { name: "Endings" }).click();
  await expect(rows.nth(0)).toContainText("Closes like “The end”");
  await expect(rows.nth(1)).toContainText("“I can’t.”");
  await rows.nth(0).getByRole("button").click();
  await expect(page.locator(".page-title")).not.toHaveText("The end");
  await expect.poll(() => selection(page)).toBe("No.");
  // The last "No.", not the first.
  expect(await page.evaluate(() => {
    const range = window.getSelection()!.getRangeAt(0).cloneRange();
    range.setStart(document.querySelector(".cm-content")!, 0);
    return range.toString();
  })).toMatch(/Mara woke late\. No\. She lit the lamp\. No\.$/);
  // Endings are still the ones shown.
  await openHabits(page);
  await expect(ends.getByRole("button", { name: "Endings" })).toHaveAttribute("aria-pressed", "true");
});

test("keeps the results and the place on the page until the novel is closed", async ({ page, request }) => {
  const lines = filler(400, "x").split(". ").map((line) => `${line.replace(".", "")}, she let out a breath.`);
  const chapter = await newChapter(request, lines.join("\n\n"));
  const second = await addChapter(request, chapter, "The return", "Nobody came.\n\nThen she let out a breath.\n\nThe end.");
  await openChapter(page, chapter);
  let panel = await openHabits(page);
  await panel.getByRole("button", { name: "Look for habits" }).click();
  await phrases(page).getByRole("button", { name: /^she let out a breath:/ }).click();
  const last = phrases(page).locator(".habits-use").last();
  await last.scrollIntoViewIfNeeded();
  const top = async () => Math.round((await last.boundingBox())!.y);
  const before = await top();
  await last.click();
  await expect(page.locator(".page-title")).toHaveText("The return");
  await expect.poll(() => selection(page)).toMatch(/let out a breath/);

  // The rest of the page takes a while to load above it.
  await page.route(/\/structure/, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 700));
    await route.continue();
  });
  await openAnalytics(page);
  await expect(page.getByRole("heading", { name: "Lengths" })).toBeAttached();
  await expect.poll(async () => Math.abs((await top()) - before)).toBeLessThanOrEqual(2);
  await expect(changed(page)).toHaveCount(0);

  // The use is written out of the chapter: it opens as a Search result would, with nothing selected.
  await last.click();
  await expect.poll(() => selection(page)).toMatch(/let out a breath/);
  await page.keyboard.type("sighed");
  await expect(saveState(page)).toHaveText("Saved");
  await openAnalytics(page);
  await expect(changed(page)).toBeVisible();
  await expect(last).toContainText("Then she let out a breath.");
  await expect.poll(async () => Math.abs((await top()) - before)).toBeLessThanOrEqual(2);
  await last.click();
  await expect(page.locator(".page-title")).toHaveText("The return");
  await expect(page.locator(".cm-content")).toContainText("Then sighed");
  expect(await selection(page)).toBe("");
  expect((await serverChapter(request, second)).content).toBe("Nobody came.\n\nThen sighed.\n\nThe end.");

  // Closing the novel clears them.
  await page.evaluate(() => { location.hash = "#/"; });
  await expect(page.getByRole("button", { name: "Import a manuscript" })).toBeVisible();
  await page.evaluate((hash) => { location.hash = hash; }, `#/p/${chapter.projectId}/${chapter.chapterId}`);
  await expect(saveState(page)).toHaveText("Saved");
  panel = await openHabits(page);
  await expect(panel.getByRole("button", { name: "Look for habits" })).toBeVisible();
  await expect(phrases(page)).toHaveCount(0);
});

test("drops the results when chapters are split or joined, even from this page", async ({ page, request }) => {
  const chapter = await twoChapters(request);
  await openChapter(page, chapter);
  const panel = await openHabits(page);
  await panel.getByRole("button", { name: "Look for habits" }).click();
  await expect(phrases(page)).toHaveCount(1);
  const actions = page.locator(".chapter-actions").first();
  await actions.locator("summary").click();
  await actions.getByRole("button", { name: "Join to next chapter" }).click();
  await page.locator("dialog.split-join").getByRole("button", { name: "Join" }).click();
  await expect(page.locator(".chapters .chapter-title")).toHaveCount(1);
  await expect(panel.getByRole("button", { name: "Look for habits" })).toBeVisible();
  await expect(phrases(page)).toHaveCount(0);

  await panel.getByRole("button", { name: "Look for habits" }).click();
  await expect(phrases(page)).toHaveCount(1);
  await page.locator(".view-menu > summary").click();
  await page.locator(".view-menu").getByRole("button", { name: "Write", exact: true }).click();
  await expect(saveState(page)).toHaveText("Saved");
  await page.locator(".cm-content").click();
  await page.keyboard.press("Control+Home");
  for (let i = 0; i < 2; i++) await page.keyboard.press("ArrowDown");
  await page.locator(".desk-more > summary", { hasText: "Tools" }).click();
  await page.locator(".desk-more-menu").getByRole("button", { name: "Split chapter here", exact: true }).click();
  await page.locator("dialog.split-join").getByRole("button", { name: "Split" }).click();
  await expect(page.locator(".chapters .chapter-title")).toHaveCount(2);
  await openHabits(page);
  await expect(panel.getByRole("button", { name: "Look for habits" })).toBeVisible();
  await expect(phrases(page)).toHaveCount(0);
});

test("doesn't open another chapter in place of one deleted since", async ({ page, request }) => {
  const chapter = await twoChapters(request);
  await openChapter(page, chapter);
  const panel = await openHabits(page);
  await panel.getByRole("button", { name: "Look for habits" }).click();
  await phrases(page).getByRole("button", { name: /^shook his head/ }).click();
  const actions = page.locator(".chapter-actions").last();
  await actions.locator("summary").click();
  page.once("dialog", (d) => void d.accept());
  await actions.getByRole("button", { name: "Delete" }).click();
  await expect(page.locator(".chapters .chapter-title")).toHaveCount(1);
  await expect(changed(page)).toBeVisible();
  await phrases(page).locator(".habits-use").last().click();
  await expect(panel.getByRole("alert")).toHaveText("“The return” is no longer in the novel. Choose Look again to count the chapters as they are now.");
  await panel.getByRole("button", { name: "Look again" }).click();
  await expect(panel.getByRole("status")).toHaveText("No phrase of three words or more is used four times.");
});

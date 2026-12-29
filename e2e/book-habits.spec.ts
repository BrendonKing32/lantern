// Habits in Analytics → Book: phrases repeated across the book (docs/design/book-habits.md, step 1),
// against the real Worker.
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, newChapter, openChapter, saveState, serverChapter, typeAtEnd, type Chapter } from "./lantern";

const FIRST = "Mara shook her head at the ferry.\n\n“I shook my head,” said Tom. “Then I shook my head again.”\n\nThe pilot shook his head, and [[Tom|the boy]] *shook* his head too.";
const SECOND = "Nobody had shook their head since Tuesday.";

const habits = (page: Page) => page.getByRole("region", { name: "Habits" });
const phrases = (page: Page) => habits(page).locator(".book-row");
const selection = (page: Page) => page.evaluate(() => window.getSelection()?.toString() ?? "");

async function openHabits(page: Page) {
  await page.locator(".view-menu > summary").click();
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: "Analytics", exact: true }).click();
  await page.getByRole("tab", { name: "Book" }).click();
  return habits(page);
}

async function twoChapters(request: APIRequestContext): Promise<Chapter> {
  const chapter = await newChapter(request, FIRST);
  const next = await (await request.post(`${API}/api/projects/${chapter.projectId}/chapters`, { data: { title: "The return" } })).json();
  expect((await request.put(`${API}/api/chapters/${next.id}`, { data: { content: SECOND, baseVersion: 0 } })).ok()).toBe(true);
  return chapter;
}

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

  await openHabits(page);
  await panel.getByRole("button", { name: "Look for habits" }).click();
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
    await panel.getByRole("button", { name: "Look for habits" }).click();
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

// How the book grew in Analytics → Book (docs/design/book-length.md): the line, its days by pointer and
// keyboard, milestones, the target, the list, and what it says with nothing to draw or no connection.
import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, newChapter, unique } from "./lantern";

const DAY = 86_400_000;
const prose = (words: number) => Array.from({ length: words }, () => "word").join(" ");
/** As the chart writes a day, in the browser's own format. */
const named = (page: Page, daysAgo: number) => page.evaluate((ms) => {
  const date = new Date(ms);
  const thisYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(thisYear ? {} : { year: "numeric" }) });
}, Date.now() - daysAgo * DAY);

/**
 * A novel begun 10 days ago: 1,000 words then, 500 more 4 days ago. Restoring a ZIP is the one way in
 * that keeps old dates, and a chapter counts from its own.
 */
async function grownNovel(request: APIRequestContext, target: number | null = null): Promise<string> {
  const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
  const chapter = (id: string, words: number, days: number, position: number) => ({
    id, created_at: ago(days), updated_at: ago(days), act_id: null, title: `Chapter ${id}`, synopsis: "", position,
    word_count: words, version: 3, revision_status: "drafting", file: `${id}.md`, content: prose(words), content_length: prose(words).length,
  });
  const res = await request.post(`${API}/api/restores`, { data: {
    importId: randomUUID(), title: `Grown novel ${unique()}`,
    backup: {
      format: "lantern-novel", format_version: 2,
      project: { id: "p", title: "Grown", created_at: ago(10), updated_at: ago(4), archived_at: null, target_words: target, target_date: null, dialect: "american" },
      acts: [], chapters: [chapter("1", 1000, 10, 0), chapter("2", 500, 4, 1)], story_guide: [], scenes: [], margin_notes: [],
      letters: [], letter_snapshots: [], attachments: [], recipients: [], submissions: [],
    },
  } });
  expect(res.status(), await res.text()).toBe(201);
  return (await res.json()).projectId;
}

async function openBook(page: Page, projectId: string) {
  await page.addInitScript(() => localStorage.setItem("lantern:analytics-tab", "book"));
  await page.goto(`/#/p/${projectId}`);
  const menu = page.locator(".view-menu");
  const views = page.getByRole("group", { name: "View" });
  await menu.or(views).first().waitFor();
  if (await menu.count()) await menu.locator("summary").click();
  await views.getByRole("button", { name: "Analytics", exact: true }).click();
  return page.getByRole("region", { name: "How the book grew" });
}

test("shows the book's length by day, with the arrow keys, a milestone, the target and a list", async ({ page, request }) => {
  const projectId = await grownNovel(request, 4000);
  for (const name of ["First draft", "Sent to readers"]) {
    expect((await request.post(`${API}/api/projects/${projectId}/milestones`, { data: { name } })).ok()).toBe(true);
  }
  const panel = await openBook(page, projectId);
  const chart = panel.getByRole("slider", { name: "The book's length by day" });
  await expect(chart).toHaveAttribute("aria-valuetext", `${await named(page, 0)}: 1,500 words`);
  await expect(panel).toContainText(`From 1,000 to 1,500 words since ${await named(page, 10)}. Biggest day's change: 500 words added on ${await named(page, 4)}.`);
  await expect(panel).toContainText("a day can be out by a few minutes' writing");

  await chart.focus();
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowLeft");
  await expect(panel.getByText(`${await named(page, 5)}: 1,000 words`, { exact: true })).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(chart).toHaveAttribute("aria-valuetext", `${await named(page, 4)}: 1,500 words`);
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowLeft"); // stays on the first day
  await expect(chart).toHaveAttribute("aria-valuetext", `${await named(page, 10)}: 1,000 words`);
  await page.keyboard.press("End");
  await expect(chart).toHaveAttribute("aria-valuenow", "10");

  const box = (await chart.boundingBox())!;
  await page.mouse.move(box.x + 60, box.y + 100);
  await expect(panel.getByText(`${await named(page, 10)}: 1,000 words`, { exact: true })).toBeVisible();

  // Both milestones are today's, so only the first name fits. Both are drawn, and both are in the list.
  await expect(chart.locator(".book-growth-milestone")).toHaveCount(2);
  await expect(chart.locator(".book-growth-label")).toHaveText(["First draft"]);
  await expect(chart.locator(".book-growth-target")).toHaveCount(1);
  await expect(panel.getByText("Target: 4,000 words")).toBeVisible();
  const milestones = panel.getByRole("list", { name: "Milestones" });
  await expect(milestones).toBeHidden();
  await panel.getByText("As a list").click();
  await expect(milestones.getByRole("listitem")).toHaveText([
    `First draft · ${await named(page, 0)} · 1,500 words`,
    `Sent to readers · ${await named(page, 0)} · 1,500 words · the same as the one before`,
  ]);
  await expect(panel.getByRole("list", { name: "At the end of each month" }).getByRole("listitem").last()).toContainText("so far · 1,500 words");
});

test("has no target line without a target, and needs a connection", async ({ page, request, context }) => {
  const panel = await openBook(page, await grownNovel(request));
  await expect(panel.getByRole("slider")).toBeVisible();
  await expect(panel.locator(".book-growth-target")).toHaveCount(0);
  await context.setOffline(true);
  await expect(panel).toContainText("needs a connection. Reconnect and try again.");
  await expect(panel.getByRole("slider")).toHaveCount(0);
  await context.setOffline(false);
  await expect(panel.getByRole("slider")).toBeVisible();
});

test("says to come back with under two days of writing, and when it can't load", async ({ page, request }) => {
  const { projectId } = await newChapter(request, "Mara left.");
  const panel = await openBook(page, projectId);
  await expect(panel).toContainText("Come back after a few days of writing to see how the book grows.");
  await expect(panel.getByRole("slider")).toHaveCount(0);

  await page.route("**/api/projects/*/length?*", (route) => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Storage is down" }) }));
  await page.reload();
  await expect((await openBook(page, projectId)).getByRole("alert")).toContainText("The book's length over time didn't load.");
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("fits the page and answers a tap", async ({ page, request }) => {
    const panel = await openBook(page, await grownNovel(request, 4000));
    const chart = panel.getByRole("slider");
    await expect(chart).toHaveAttribute("aria-valuetext", /: 1,500 words$/);
    const box = (await chart.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    await expect.poll(() => chart.locator("svg").evaluate((svg) => Number(svg.getAttribute("width")))).toBe(Math.round(box.width));
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await chart.tap({ position: { x: 62, y: 100 } });
    await expect(panel.getByText(`${await named(page, 10)}: 1,000 words`, { exact: true })).toBeVisible();
  });
});

import { expect, test, type Page } from "@playwright/test";

const projectId = "p1";
const chapterId = "c1";
const stamp = "2026-01-01T00:00:00.000Z";
const chapter = {
  id: chapterId,
  project_id: projectId,
  title: "Chapter 1",
  synopsis: "",
  revision_status: "drafting",
  position: 0,
  word_count: 0,
  version: 0,
  updated_at: stamp,
  act_id: null,
};

async function serveNovel(page: Page) {
  // Every list the novel page asks for is empty unless a route below says otherwise.
  await page.route("**/api/**", (route) =>
    route.request().method() === "GET" ? route.fulfill({ json: [] }) : route.fulfill({ status: 503, json: { error: "offline" } }),
  );
  await page.route(`**/api/projects/${projectId}`, (route) => route.fulfill({
    json: {
      project: {
        id: projectId,
        title: "The Harbour",
        created_at: stamp,
        updated_at: stamp,
        target_words: null,
        target_date: null,
        dialect: "american",
      },
      chapters: [chapter],
      acts: [],
    },
  }));
  await page.route(`**/api/chapters/${chapterId}`, (route) => route.fulfill({ json: { ...chapter, content: "" } }));
  await page.route(`**/api/chapters/${chapterId}/claude-draft`, (route) => route.fulfill({ json: null }));
  await page.route(`**/api/projects/${projectId}/grammar`, (route) => route.fulfill({ json: { words: [], ignored: [] } }));
  await page.route(`**/api/projects/${projectId}/scenes`, (route) => route.fulfill({ json: { scenes: [], placeholders: [] } }));
  await page.route("**/api/stats*", (route) => route.fulfill({
    json: { daily_goal: null, today: 0, revised_today: 0, streak_counts_revision: false, streak: 0, best_streak: 0, days: [] },
  }));
}

test("opens More → Share and keeps the dialog open until the writer closes it", async ({ page }) => {
  await serveNovel(page);
  await page.goto(`/#/p/${projectId}`);

  const heading = page.getByRole("heading", { name: "Share “The Harbour”" });
  const openShare = async () => {
    await page.locator(".desk-more summary", { hasText: "More" }).click();
    await page.getByRole("button", { name: "Share", exact: true }).click();
    await expect(heading).toBeVisible();
  };

  await openShare();
  // Under StrictMode the dialog used to close itself right after opening.
  await page.waitForTimeout(300);
  await expect(heading).toBeVisible();

  await page.getByRole("button", { name: "Close sharing" }).click();
  await expect(heading).toHaveCount(0);

  await openShare();
  await page.keyboard.press("Escape");
  await expect(heading).toHaveCount(0);
});

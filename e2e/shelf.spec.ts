import { expect, test } from "@playwright/test";

test("opens an empty shelf and creates a novel name form", async ({ page }) => {
  await page.route("**/api/projects", async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({ json: [] });
    } else {
      await route.fallback();
    }
  });
  await page.route("**/api/trash/projects", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/stats*", (route) => route.fulfill({
    json: {
      daily_goal: null,
      today: 0,
      revised_today: 0,
      streak_counts_revision: false,
      streak: 0,
      best_streak: 0,
      days: [],
    },
  }));

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Lantern" })).toBeVisible();
  await expect(page.getByText("Nothing on the shelf yet. Name your first novel to begin.")).toBeVisible();
  await expect(page.getByLabel("Novel title")).toBeVisible();
  await expect(page.getByRole("button", { name: "Create novel" })).toBeEnabled();
});

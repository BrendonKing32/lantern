import { expect, test } from "@playwright/test";
import { newChapter } from "./lantern";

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

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("puts the novels first, and remembers whether Writing activity is open", async ({ page, request }) => {
    const ids = [(await newChapter(request, "The ford.")).projectId, (await newChapter(request, "The crossing.")).projectId];
    // The other tests' novels share the shelf; show only these two.
    await page.route("**/api/projects", async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const response = await route.fetch();
      const novels: { id: string }[] = await response.json();
      await route.fulfill({ response, json: novels.filter((novel) => ids.includes(novel.id)) });
    });
    await page.route("**/api/series", (route) => route.request().method() === "GET" ? route.fulfill({ json: [] }) : route.fallback());
    await page.route("**/api/trash/projects", (route) => route.fulfill({ json: [] }));
    await page.goto("/");

    const panel = page.getByRole("region", { name: "Today's writing" });
    const summary = panel.locator("summary", { hasText: "Writing activity" });
    const revising = panel.getByRole("checkbox", { name: "Count revising toward my streak" });
    await expect(summary).toBeVisible();
    await expect(panel.getByRole("button", { name: /daily goal|Change goal/ })).toBeVisible();
    await expect(panel.locator(".calendar")).toBeHidden();
    await expect(revising).toBeHidden();
    const novels = page.locator(".book-name");
    await expect(novels).toHaveCount(2);
    await expect(novels.nth(0)).toBeInViewport({ ratio: 1 });
    await expect(novels.nth(1)).toBeInViewport({ ratio: 1 });

    await summary.click();
    await expect(panel.locator(".calendar")).toBeVisible();
    await expect(revising).toBeVisible();
    await page.reload();
    await expect(panel.locator(".calendar")).toBeVisible();
    await summary.click();
    await expect(panel.locator(".calendar")).toBeHidden();
    await page.reload();
    await expect(summary).toBeVisible();
    await expect(panel.locator(".calendar")).toBeHidden();
  });

  test("says when the streak choice didn't save, even with Writing activity closed", async ({ page }) => {
    await page.goto("/");
    const panel = page.getByRole("region", { name: "Today's writing" });
    const summary = panel.locator("summary", { hasText: "Writing activity" });
    await summary.click();
    await page.route("**/api/**", (route) => route.request().method() === "GET" ? route.fallback() : route.fulfill({ status: 500, json: { error: "Couldn't save that. Try again." } }));
    await panel.getByRole("checkbox", { name: "Count revising toward my streak" }).click();
    await expect(panel.getByRole("alert")).toBeVisible();
    await summary.click();
    await expect(panel.locator(".calendar")).toBeHidden();
    await expect(panel.getByRole("alert")).toBeVisible();
  });
});

// The View menu stands in for the view switch where it can't fit (docs/design/tablet-view-menu.md).
import { expect, test, type Page } from "@playwright/test";
import { newChapter, openChapter } from "./lantern";

const viewMenu = (page: Page) => page.locator(".view-menu");
const viewMenuButton = (page: Page) => page.locator(".view-menu > summary");
const viewSwitch = (page: Page) => page.locator(".view-switch");

for (const viewport of [
  { width: 820, height: 1180 }, // iPad Air 11" in portrait
  { width: 1133, height: 744 }, // iPad mini in landscape
]) {
  test.describe(`at ${viewport.width}×${viewport.height}`, () => {
    test.use({ viewport });

    test("keeps the desk bar on one row with the views in a View menu", async ({ page, request }) => {
      await openChapter(page, await newChapter(request, "The ford was already lost."));

      await expect(viewSwitch(page)).toHaveCount(0);
      await expect(viewMenuButton(page)).toHaveText("View: Write");
      await expect(viewMenuButton(page)).toHaveAccessibleName("View: Write");
      const bar = await page.locator(".desk-bar").boundingBox();
      const more = await page.locator(".desk-more:not(.view-menu) > summary", { hasText: "More" }).boundingBox();
      expect(bar!.height).toBeLessThan(more!.height * 2);

      // Choosing a view opens it and closes the menu.
      await viewMenuButton(page).click();
      await expect(page.getByRole("group", { name: "View" }).getByRole("button", { name: "Write" })).toHaveAttribute("aria-pressed", "true");
      await page.getByRole("group", { name: "View" }).getByRole("button", { name: "Story Guide" }).click();
      await expect(page.getByRole("region", { name: "Story Guide" })).toBeVisible();
      await expect(viewMenuButton(page)).toHaveAccessibleName("View: Story Guide");
      await expect(viewMenu(page)).not.toHaveAttribute("open");
    });

    test("closes the View menu like the other desk menus", async ({ page, request }) => {
      await openChapter(page, await newChapter(request, "The water was the wrong colour."));

      // Opening Tools closes the View menu.
      await viewMenuButton(page).click();
      await expect(viewMenu(page)).toHaveAttribute("open");
      await page.locator(".desk-more > summary", { hasText: "Tools" }).click();
      await expect(viewMenu(page)).not.toHaveAttribute("open");
      await page.locator(".desk-more > summary", { hasText: "Tools" }).click();

      // Escape closes it and puts focus back on its button.
      await viewMenuButton(page).click();
      await expect(viewMenu(page)).toHaveAttribute("open");
      await page.keyboard.press("Escape");
      await expect(viewMenu(page)).not.toHaveAttribute("open");
      await expect(viewMenuButton(page)).toBeFocused();
    });

    test("names no view while Search is open", async ({ page, request }) => {
      await openChapter(page, await newChapter(request, "Reeds along the bank."));

      await page.locator(".desk-actions").getByRole("button", { name: "Search", exact: true }).click();
      await expect(page.getByRole("region", { name: "Search and replace across the whole book" })).toBeVisible();
      await expect(viewMenuButton(page)).toHaveAccessibleName("View");
      await viewMenuButton(page).click();
      await expect(page.getByRole("group", { name: "View" }).locator('[aria-pressed="true"]')).toHaveCount(0);
    });
  });
}

for (const viewport of [
  { width: 1180, height: 820 }, // iPad Air 11" in landscape
  { width: 1280, height: 800 },
]) {
  test.describe(`at ${viewport.width}×${viewport.height}`, () => {
    test.use({ viewport });

    test("keeps the view switch", async ({ page, request }) => {
      await openChapter(page, await newChapter(request, "Lamplight."));
      await expect(viewSwitch(page)).toBeVisible();
      await expect(viewSwitch(page).getByRole("button", { name: "Write" })).toHaveAttribute("aria-pressed", "true");
      await expect(viewMenu(page)).toHaveCount(0);
    });
  });
}

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("keeps the views under More", async ({ page, request }) => {
    const chapter = await newChapter(request, "Lamplight.");
    await page.goto(`/#/p/${chapter.projectId}/${chapter.chapterId}`);
    await expect(page.locator(".desk-more > summary", { hasText: "More" })).toBeVisible();
    await expect(viewMenu(page)).toHaveCount(0);
    await expect(viewSwitch(page)).toHaveCount(0);
    await page.locator(".desk-more > summary", { hasText: "More" }).click();
    await expect(page.locator(".desk-more-menu").getByRole("group", { name: "View" }).getByRole("button", { name: "Story Guide" })).toBeVisible();
  });
});

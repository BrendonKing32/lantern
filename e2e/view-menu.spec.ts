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
  { width: 1380, height: 800 },
  { width: 1440, height: 900 },
  { width: 1639, height: 900 }, // the widest bar with the theme menu in More
  { width: 1640, height: 900 },
]) {
  test.describe(`at ${viewport.width}×${viewport.height}`, () => {
    test.use({ viewport });

    test("keeps the view switch", async ({ page, request }) => {
      await openChapter(page, await newChapter(request, "Lamplight."));
      await expect(viewSwitch(page)).toBeVisible();
      await expect(viewSwitch(page).getByRole("button", { name: "Write" })).toHaveAttribute("aria-pressed", "true");
      await expect(viewMenu(page)).toHaveCount(0);

      // One row in Write, which has the most buttons, so the page doesn't jump between views.
      const barHeight = async () => (await page.locator(".desk-bar").boundingBox())!.height;
      const writing = await barHeight();
      await viewSwitch(page).getByRole("button", { name: "Corkboard" }).click();
      await expect(page.getByRole("region", { name: "Corkboard" })).toBeVisible();
      expect(await barHeight()).toBe(writing);
      const more = await page.locator(".desk-more > summary", { hasText: "More" }).boundingBox();
      expect(writing).toBeLessThan(more!.height * 2);
    });
  });
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`the Story Guide starts at the top at ${viewport.width}×${viewport.height}`, async ({ page, request }) => {
    const chapter = await newChapter(request, "Lamplight.");
    await page.setViewportSize(viewport);
    await page.goto(`/#/p/${chapter.projectId}/${chapter.chapterId}`);
    await expect(page.locator(".desk-more > summary", { hasText: "More" })).toBeVisible();
    if (viewport.width < 600) await viewMenuButton(page).click();
    await page.getByRole("group", { name: "View" }).getByRole("button", { name: "Story Guide" }).click();
    const search = page.locator(".bible-search");
    await expect(search).toBeVisible();
    const bar = (await page.locator(".desk-bar").boundingBox())!;
    // Room for the heading and, on a phone, the link back to the chapter on a line of its own.
    expect((await search.boundingBox())!.y - (bar.y + bar.height)).toBeLessThan(140);
  });
}

for (const viewport of [{ width: 390, height: 844 }, { width: 360, height: 740 }]) {
  test.describe(`on a phone at ${viewport.width}×${viewport.height}`, () => {
    test.use({ viewport });

    test("has a View menu in the bar, on one row in every view", async ({ page, request }) => {
      await openChapter(page, await newChapter(request, "Lamplight."));
      const more = page.locator(".desk-more > summary", { hasText: "More" });
      const expectOneRow = async () => {
        const bar = (await page.locator(".desk-bar").boundingBox())!;
        expect(bar.height).toBeLessThan((await more.boundingBox())!.height * 2);
        expect(await page.locator(".desk-bar").evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
      };
      await expect(viewSwitch(page)).toHaveCount(0);
      await expect(viewMenuButton(page)).toHaveAccessibleName("View: Write");
      await expectOneRow();
      await page.getByRole("button", { name: "Edit", exact: true }).click();
      await expect(page.getByRole("button", { name: "Done", exact: true })).toBeVisible();
      await expectOneRow();

      // More no longer lists the views, and opening one menu closes the other.
      await more.click();
      await expect(page.getByRole("group", { name: "View", exact: true })).toHaveCount(0);
      await viewMenuButton(page).click();
      await expect(page.locator(".desk-more:not(.view-menu)[open]")).toHaveCount(0);

      // The menu is all on screen, and its items are easy to tap.
      const menu = page.getByRole("group", { name: "View", exact: true });
      const box = (await menu.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
      expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);

      const names = ["Corkboard", "Scenes", "Timeline", "Story Guide", "Submissions", "Analytics", "Revision pass", "To-do"];
      for (const name of names) {
        if (!(await menu.isVisible())) await viewMenuButton(page).click();
        const item = menu.getByRole("button", { name, exact: true });
        expect((await item.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        await item.click();
        await expect(viewMenuButton(page)).toHaveAccessibleName(`View: ${name}`);
        await expect(viewMenu(page)).not.toHaveAttribute("open");
        await expectOneRow();
        // The whole name shows.
        expect(await page.locator(".view-menu-name").evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
      }
    });
  });
}

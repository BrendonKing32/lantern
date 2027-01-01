// Every view but Write has one heading, in one style and one place (docs/design/ui-refinements.md).
import { expect, test } from "@playwright/test";
import { newChapter, openChapter } from "./lantern";

const VIEWS = ["Corkboard", "Scenes", "Timeline", "Story Guide", "Submissions", "Analytics", "Revision pass", "To-do"];

for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
  test(`every view's heading names it and sits in the same place at ${viewport.width} wide`, async ({ page, request }) => {
    await page.setViewportSize(viewport);
    await openChapter(page, await newChapter(request, "The ford was already lost."));
    await expect(page.locator(".view-title")).toHaveCount(0);

    const places: { view: string; top: number; padding: string; font: string }[] = [];
    for (const view of VIEWS) {
      const menu = page.locator(".view-menu > summary");
      if (await menu.count()) await menu.click();
      await page.getByRole("group", { name: "View", exact: true }).getByRole("button", { name: view, exact: true }).click();
      const title = page.locator("h2.view-title");
      await expect(title).toHaveText(view);
      await expect(page.locator(".view-stage h2")).toHaveCount(1);
      await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running"));
      places.push(await title.evaluate((el, name) => {
        const page = getComputedStyle(el.closest(".view-page")!);
        const own = getComputedStyle(el);
        const bar = document.querySelector(".desk-bar")!.getBoundingClientRect();
        return {
          view: name,
          top: Math.round(el.getBoundingClientRect().top - bar.bottom),
          padding: `${page.paddingLeft} ${page.paddingRight}`,
          font: `${own.fontFamily} ${own.fontSize} ${own.fontWeight}`,
        };
      }, view));
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    }
    const { view: _, ...first } = places[0]!;
    expect(places).toEqual(VIEWS.map((view) => ({ view, ...first })));
    expect(first.padding).toBe(viewport.width <= 600 ? "16px 16px" : "24px 24px");
  });
}

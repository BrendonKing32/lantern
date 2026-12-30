// Names on scene cards that mean the same Story Guide entry count as one person.
import { expect, test } from "@playwright/test";
import { API, newChapter, openChapter } from "./lantern";

test("counts one person once in Analytics and Timeline, and opens their entry", async ({ page, request }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const novel = await newChapter(request, "The ferry left at dusk.\n\n***\n\nThe lamp was out.");
  const project = `${API}/api/projects/${novel.projectId}`;
  expect((await request.post(`${project}/bible`, { data: { kind: "character", name: "Mara Hale", aliases: ["Mara"] } })).ok()).toBe(true);
  const cards = [
    { title: "The ferry", pov: "Mara", location: "Harbour", characters: "Mara, Tom", story_time: "Day 1" },
    { title: "The lamp", pov: "Mara Hale", location: "Lighthouse", characters: "Mara Hale", story_time: "Day 1" },
  ];
  for (const [i, data] of cards.entries()) {
    const scene = await (await request.post(`${project}/scenes`, { data: { chapterId: novel.chapterId } })).json();
    expect((await request.patch(`${API}/api/scenes/${scene.id}`, { data: { ...data, link: { passage_index: i } } })).ok()).toBe(true);
  }
  await openChapter(page, novel);
  const view = (name: string) => page.getByRole("button", { name, exact: true }).first().click();

  await view("Scenes");
  await expect(page.locator(".scene-card").filter({ hasText: "The ferry" }).getByText("Clashes with The lamp")).toBeVisible();
  await view("Timeline");
  await expect(page.getByText("Mara Hale is at the Harbour and at the Lighthouse on Day 1")).toBeVisible();
  await page.getByRole("button", { name: "By point of view" }).click();
  await expect(page.locator(".timeline-lane")).toHaveText(["Mara Hale"]);

  await view("Analytics");
  await page.getByRole("tab", { name: "Book" }).click();
  const pov = page.getByRole("region", { name: "Point of view" });
  await expect(pov.locator(".book-share-line")).toHaveText(["Mara Hale · 9 words · 100% · 2 scenes"]);
  const characters = page.getByRole("region", { name: "Character appearances" });
  await expect(characters.locator("summary")).toHaveText(["Mara Hale · 2 scenes", "Tom · 1 scene"]);
  await expect(characters.getByRole("button", { name: /in the Story Guide/ })).toHaveCount(1);
  await pov.getByRole("button", { name: "Mara Hale" }).click();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Mara Hale");
});

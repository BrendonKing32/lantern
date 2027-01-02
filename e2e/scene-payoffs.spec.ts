// Plants and payoffs on scene cards (docs/design/payoffs.md, step 1).
import { expect, test, type Page } from "@playwright/test";
import { API, newChapter, openChapter } from "./lantern";

const openScenes = (page: Page) => page.getByRole("button", { name: "Scenes", exact: true }).first().click();
const editor = (page: Page) => page.getByRole("group", { name: "Plants and payoffs" });
const does = (page: Page, name: string) => editor(page).getByLabel(`What this scene does for ${name}`);

test("names a clue on one card, pays it off on another, and still shows both offline", async ({ page, context, request }) => {
  // Wide enough for the views to be buttons in the bar.
  await page.setViewportSize({ width: 1600, height: 900 });
  const novel = await newChapter(request, "The ferry left at dusk.");
  const project = `${API}/api/projects/${novel.projectId}`;
  for (const title of ["The ferry", "The storm"]) {
    const scene = await (await request.post(`${project}/scenes`, { data: { chapterId: null } })).json();
    expect((await request.patch(`${API}/api/scenes/${scene.id}`, { data: { title } })).ok()).toBe(true);
  }
  expect((await request.post(`${project}/threads`, { data: { name: "The debt" } })).ok()).toBe(true);

  await openChapter(page, novel);
  await openScenes(page);
  const ferry = page.locator(".scene-card").filter({ hasText: "The ferry" });
  const storm = page.locator(".scene-card").filter({ hasText: "The storm" });
  const edit = (card: typeof ferry) => card.getByRole("button", { name: "Edit", exact: true }).click();
  const save = () => page.getByRole("button", { name: "Save", exact: true }).click();

  // A new one is planted here; a thread ticked at the same time is saved with it.
  await edit(ferry);
  const field = editor(page).getByLabel("New clue, secret or promise");
  for (const name of ["The key", "Tom's lie"]) {
    await field.fill(name);
    await field.press("Enter");
    await expect(does(page, name)).toHaveValue("plant");
  }
  await field.fill("the KEY");
  await editor(page).getByRole("button", { name: "Add one" }).click();
  await expect(editor(page).getByRole("alert")).toHaveText("“The key” is already on this card.");
  await page.getByRole("group", { name: "Threads" }).getByRole("checkbox", { name: "The debt", exact: true }).check();
  await save();
  await expect(ferry.getByText("Plants: The key, Tom's lie", { exact: true })).toBeVisible();
  await expect(ferry.getByText("Threads: The debt", { exact: true })).toBeVisible();

  // One planted elsewhere starts as a reminder. A name typed again is the one the novel has.
  await edit(storm);
  await editor(page).getByLabel("Choose one from this novel").selectOption("The key");
  await expect(does(page, "The key")).toHaveValue("remind");
  await field.fill("tom's LIE");
  await field.press("Enter");
  await expect(does(page, "Tom's lie")).toHaveValue("remind");
  await does(page, "Tom's lie").selectOption("Pays off");
  await save();
  await expect(storm.getByText("Reminds: The key. Pays off: Tom's lie", { exact: true })).toBeVisible();
  expect(await (await request.get(`${project}/payoffs`)).json()).toHaveLength(2);

  // Removing a line keeps focus in the list, and takes the mark off only when the card is saved.
  await page.reload();
  await openScenes(page);
  await edit(storm);
  await editor(page).getByRole("button", { name: "Remove The key from this card" }).click();
  await expect(does(page, "Tom's lie")).toBeFocused();
  await save();
  await expect(storm.getByText("Pays off: Tom's lie", { exact: true })).toBeVisible();

  // Losing the connection with the card open: nothing can be added or saved.
  await edit(storm);
  await context.setOffline(true);
  await expect(editor(page).getByText("Reconnect to add one.")).toBeVisible();
  await expect(field).toBeDisabled();
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Corkboard", exact: true }).first().click();
  await openScenes(page);
  await expect(ferry.getByText("Plants: The key, Tom's lie", { exact: true })).toBeVisible();
  await context.setOffline(false);
});

test("fits the card editor on a phone", async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const novel = await newChapter(request, "The ferry left at dusk.");
  const project = `${API}/api/projects/${novel.projectId}`;
  const scene = await (await request.post(`${project}/scenes`, { data: { chapterId: null } })).json();
  const key = await (await request.post(`${project}/payoffs`, { data: { name: "The key to the lamp room that Mara's father hid before the storm" } })).json();
  expect((await request.patch(`${API}/api/scenes/${scene.id}`, { data: { title: "The ferry", payoffs: [{ id: key.id, role: "plant" }] } })).ok()).toBe(true);
  await page.addInitScript(([name]) => sessionStorage.setItem(name, "scenes"), [`lantern:view:${novel.projectId}`]);
  await page.goto(`/#/p/${novel.projectId}/${novel.chapterId}`);
  await page.locator(".scene-card").filter({ hasText: "The ferry" }).getByRole("button", { name: "Edit", exact: true }).click();
  await does(page, key.name).selectOption("Reminds");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText(`Reminds: ${key.name}`, { exact: true })).toBeVisible();
});

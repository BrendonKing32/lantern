import { expect, test, type Page } from "@playwright/test";
import { API, newChapter, openChapter } from "./lantern";

const openScenes = (page: Page) => page.getByRole("button", { name: "Scenes", exact: true }).first().click();

test("adds a thread from a card, resolves it there, and still names it offline", async ({ page, context, request }) => {
  // Wide enough for the views to be buttons in the bar.
  await page.setViewportSize({ width: 1600, height: 900 });
  const novel = await newChapter(request, "The ferry left at dusk.");
  const project = `${API}/api/projects/${novel.projectId}`;
  for (const title of ["The ferry", "The storm"]) {
    const scene = await (await request.post(`${project}/scenes`, { data: { chapterId: null } })).json();
    expect((await request.patch(`${API}/api/scenes/${scene.id}`, { data: { title } })).ok()).toBe(true);
  }
  expect((await request.post(`${project}/threads`, { data: { name: "Mara and Tom" } })).ok()).toBe(true);

  await openChapter(page, novel);
  await openScenes(page);
  const ferry = page.locator(".scene-card").filter({ hasText: "The ferry" });
  const storm = page.locator(".scene-card").filter({ hasText: "The storm" });
  await ferry.getByRole("button", { name: "Edit", exact: true }).click();
  const editor = page.getByRole("group", { name: "Threads" });
  await expect(editor.getByRole("checkbox")).toHaveCount(1);

  // A name already taken is refused beside the field, and nothing is ticked.
  await editor.getByLabel("New thread").fill("mara and tom");
  await editor.getByRole("button", { name: "Add a thread" }).click();
  await expect(editor.getByRole("alert")).toHaveText("This novel already has a thread called “Mara and Tom”. Choose another name.");
  await expect(editor.getByRole("checkbox", { checked: true })).toHaveCount(0);

  await editor.getByLabel("New thread").fill("The debt");
  await editor.getByLabel("New thread").press("Enter");
  await expect(editor.getByRole("checkbox", { name: "The debt", exact: true })).toBeChecked();
  await expect(editor.getByRole("alert")).toHaveCount(0);
  await editor.getByRole("checkbox", { name: "Resolves it here: The debt" }).check();
  await editor.getByRole("checkbox", { name: "Mara and Tom", exact: true }).check();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(ferry.getByText("Threads: Mara and Tom, The debt (resolved here)", { exact: true })).toBeVisible();

  await page.reload();
  await openScenes(page);
  await expect(ferry.getByText("Threads: Mara and Tom, The debt (resolved here)", { exact: true })).toBeVisible();
  await expect(storm.getByText("Threads:")).toHaveCount(0);
  await ferry.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(editor.getByRole("checkbox", { name: "The debt", exact: true })).toBeChecked();
  await expect(editor.getByRole("checkbox", { name: "Resolves it here: The debt" })).toBeChecked();
  await expect(editor.getByRole("checkbox", { name: "Resolves it here: Mara and Tom" })).not.toBeChecked();

  // Losing the connection with the card open: nothing about threads can be added or saved.
  await context.setOffline(true);
  await expect(editor.getByText("Reconnect to add a thread.")).toBeVisible();
  await expect(editor.getByLabel("New thread")).toBeDisabled();
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();

  // The cards kept on this device still name their threads, and can't be edited.
  await page.getByRole("button", { name: "Corkboard", exact: true }).first().click();
  await openScenes(page);
  await expect(ferry.getByText("Threads: Mara and Tom, The debt (resolved here)", { exact: true })).toBeVisible();
  await expect(ferry.getByRole("button", { name: "Edit", exact: true })).toBeDisabled();
  await context.setOffline(false);
});

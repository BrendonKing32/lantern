// A scene card being edited: Lantern asks before dropping what isn't saved.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { API, newChapter, openChapter } from "./lantern";

const view = (page: Page, name: string) => page.getByRole("button", { name, exact: true }).first();
const QUESTION = "Leave without saving? Your changes to the scene card “The ferry” will be lost.";

/** Do something that asks once, and answer it. */
async function answering(page: Page, stay: boolean, action: () => Promise<unknown>) {
  const asked: string[] = [];
  const answer = (dialog: import("@playwright/test").Dialog) => {
    asked.push(dialog.message());
    void (stay ? dialog.dismiss() : dialog.accept());
  };
  page.on("dialog", answer);
  await action();
  await expect.poll(() => asked).toEqual([QUESTION]);
  page.off("dialog", answer);
}

test("asks before leaving Scenes with an unsaved card, and only then", async ({ page, request }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const novel = await newChapter(request, "The ferry left at dusk.");
  const project = `${API}/api/projects/${novel.projectId}`;
  for (const title of ["The ferry", "The storm"]) {
    const scene = await (await request.post(`${project}/scenes`, { data: { chapterId: null } })).json();
    expect((await request.patch(`${API}/api/scenes/${scene.id}`, { data: { title } })).ok()).toBe(true);
  }
  const unexpected: string[] = [];
  await page.goto("/");
  await openChapter(page, novel);
  await view(page, "Scenes").click();
  const edit = (title: string) => page.locator(".scene-card").filter({ hasText: title }).getByRole("button", { name: "Edit", exact: true });
  const summary = page.getByLabel("Summary");

  // Nothing typed: nothing asked.
  const count = (dialog: import("@playwright/test").Dialog) => { unexpected.push(dialog.message()); void dialog.accept(); };
  page.on("dialog", count);
  await edit("The ferry").click();
  await view(page, "Corkboard").click();
  await view(page, "Scenes").click();
  await edit("The ferry").click();
  await summary.fill("Mara leaves.");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await view(page, "Corkboard").click();
  await view(page, "Scenes").click();
  await edit("The ferry").click();
  page.off("dialog", count);
  expect(unexpected).toEqual([]);

  // Staying keeps the edit, whichever way out was tried.
  await summary.fill("Mara leaves without Tom.");
  const address = page.url();
  for (const leave of [
    () => view(page, "Corkboard").click(),
    () => page.getByRole("button", { name: "By thread", exact: true }).click(),
    () => edit("The storm").click(),
    () => page.locator(".home-link").click(),
    () => page.evaluate(() => { location.hash = "#/changelog"; }),
  ]) {
    await answering(page, true, leave);
    await expect(summary).toHaveValue("Mara leaves without Tom.");
    expect(page.url()).toBe(address);
  }

  // Leaving anyway drops it, and asks once.
  await answering(page, false, () => view(page, "Corkboard").click());
  await expect(summary).toHaveCount(0);
  await view(page, "Scenes").click();
  await edit("The ferry").click();
  await expect(summary).toHaveValue("");

  // Saved: nothing to ask about.
  await summary.fill("Mara leaves.");
  page.on("dialog", count);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  // The form closes once the save is done. Its own text would match before that.
  await expect(summary).toHaveCount(0);
  await expect(page.locator(".scene-card").getByText("Mara leaves.", { exact: true })).toBeVisible();
  await page.locator(".home-link").click();
  await expect(page).toHaveURL(/#\/$/);
  // The address changes before Lantern would ask, so wait for the novel to close.
  await expect(page.locator(".desk")).toHaveCount(0);
  expect(unexpected).toEqual([]);
});

test("closes a saved card, and lets the writer leave, while the cards are still reloading", async ({ page, request }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const novel = await newChapter(request, "The ferry left at dusk.");
  const project = `${API}/api/projects/${novel.projectId}`;
  const scene = await (await request.post(`${project}/scenes`, { data: { chapterId: null } })).json();
  expect((await request.patch(`${API}/api/scenes/${scene.id}`, { data: { title: "The ferry" } })).ok()).toBe(true);
  await openChapter(page, novel);
  await view(page, "Scenes").click();
  await page.locator(".scene-card").getByRole("button", { name: "Edit", exact: true }).click();
  const summary = page.getByLabel("Summary");
  await summary.fill("Mara leaves.");
  // Lantern trims the names, so the saved card differs from what was typed.
  await page.getByLabel("Characters").fill("Mara, Tom ");
  const unexpected: string[] = [];
  page.on("dialog", (dialog) => { unexpected.push(dialog.message()); void dialog.accept(); });
  // The card saves, but the reload after it doesn't answer until the writer has gone.
  let answer = () => {};
  const gone = new Promise<void>((resolve) => { answer = resolve; });
  let reloading = false;
  await page.route(`**/api/projects/${novel.projectId}/scenes`, async (route) => { reloading = true; await gone; await route.continue(); });
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(summary).toHaveCount(0);
  await expect(page.locator(".scene-summary")).toHaveText("Mara leaves.");
  await expect.poll(() => reloading).toBe(true);
  await page.locator(".home-link").click();
  await expect(page.locator(".desk")).toHaveCount(0);
  expect(unexpected).toEqual([]);
  const kept = await (await request.get(`${project}/scenes`)).json();
  expect(kept.scenes[0].summary).toBe("Mara leaves.");
  answer();
  await page.unrouteAll({ behavior: "wait" });
});

test("closes a saved thread, and lets the writer leave, while the threads are still reloading", async ({ page, request }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const novel = await newChapter(request, "The ferry left at dusk.");
  const threads = `${API}/api/projects/${novel.projectId}/threads`;
  expect((await request.post(threads, { data: { name: "The debt" } })).ok()).toBe(true);
  await openChapter(page, novel);
  await view(page, "Scenes").click();
  await page.getByRole("button", { name: "By thread", exact: true }).click();
  await page.getByRole("button", { name: "Threads", exact: true }).click();
  await page.getByRole("button", { name: "Edit The debt" }).click();
  const note = page.getByLabel("Note on The debt");
  await note.fill("Paid in the last chapter.");
  const unexpected: string[] = [];
  page.on("dialog", (dialog) => { unexpected.push(dialog.message()); void dialog.accept(); });
  let answer = () => {};
  const gone = new Promise<void>((resolve) => { answer = resolve; });
  let reloading = false;
  await page.route(`**/api/projects/${novel.projectId}/threads`, async (route) => { reloading = true; await gone; await route.continue(); });
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(note).toHaveCount(0);
  await expect(page.locator(".thread-note")).toHaveText("Paid in the last chapter.");
  await expect.poll(() => reloading).toBe(true);
  await page.locator(".home-link").click();
  await expect(page.locator(".desk")).toHaveCount(0);
  expect(unexpected).toEqual([]);
  const kept = await (await request.get(threads)).json();
  expect(kept[0].note).toBe("Paid in the last chapter.");
  answer();
  await page.unrouteAll({ behavior: "wait" });
});

test("keeps what is typed while a card or thread is saving", async ({ page, request }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const novel = await newChapter(request, "The ferry left at dusk.");
  const project = `${API}/api/projects/${novel.projectId}`;
  const scene = await (await request.post(`${project}/scenes`, { data: { chapterId: null } })).json();
  expect((await request.patch(`${API}/api/scenes/${scene.id}`, { data: { title: "The ferry" } })).ok()).toBe(true);
  expect((await request.post(`${project}/threads`, { data: { name: "The debt" } })).ok()).toBe(true);
  await openChapter(page, novel);
  await view(page, "Scenes").click();
  const save = page.getByRole("button", { name: "Save", exact: true });

  /** Press Save, type more before the save is answered, and save again. */
  const typeWhileSaving = async (field: Locator, url: string, saved: () => Promise<string>) => {
    let answer = () => {};
    const typed = new Promise<void>((resolve) => { answer = resolve; });
    await page.route(url, async (route) => { await typed; await route.continue(); });
    await field.fill("Mara leaves.");
    await save.click();
    await expect(save).toBeDisabled();
    await field.fill("Mara leaves without Tom.");
    answer();
    // The first save is done, and the form is still open with the rest.
    await expect(save).toBeEnabled();
    await expect(field).toHaveValue("Mara leaves without Tom.");
    expect(await saved()).toBe("Mara leaves.");
    await save.click();
    await expect(field).toHaveCount(0);
    expect(await saved()).toBe("Mara leaves without Tom.");
  };

  await page.locator(".scene-card").getByRole("button", { name: "Edit", exact: true }).click();
  const summary = page.getByLabel("Summary");
  await typeWhileSaving(summary, "**/api/scenes/*", async () => (await (await request.get(`${project}/scenes`)).json()).scenes[0].summary);

  await page.getByRole("button", { name: "By thread", exact: true }).click();
  await page.getByRole("button", { name: "Threads", exact: true }).click();
  await page.getByRole("button", { name: "Edit The debt" }).click();
  await typeWhileSaving(page.getByLabel("Note on The debt"), "**/api/threads/*", async () => (await (await request.get(`${project}/threads`)).json())[0].note);
});

test("keeps the card and the way back when the browser's Back is refused", async ({ page, request }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const novel = await newChapter(request, "The ferry left at dusk.");
  const scene = await (await request.post(`${API}/api/projects/${novel.projectId}/scenes`, { data: { chapterId: null } })).json();
  expect((await request.patch(`${API}/api/scenes/${scene.id}`, { data: { title: "The ferry" } })).ok()).toBe(true);
  await page.goto("/#/");
  await page.evaluate((hash) => { location.hash = hash; }, `#/p/${novel.projectId}/${novel.chapterId}`);
  await view(page, "Scenes").click();
  await page.locator(".scene-card").getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByLabel("Summary").fill("Mara leaves.");
  const address = page.url();
  await answering(page, true, () => page.evaluate(() => history.back()));
  await expect(page.getByLabel("Summary")).toHaveValue("Mara leaves.");
  expect(page.url()).toBe(address);
  await answering(page, false, () => page.evaluate(() => history.back()));
  await expect(page).toHaveURL(/#\/$/);
  await expect(page.getByLabel("Summary")).toHaveCount(0);
});

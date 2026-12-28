// By thread in Scenes, and changing the novel's threads there (docs/design/plot-threads.md, step 2).
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, newChapter, openChapter, type Chapter } from "./lantern";

const openScenes = (page: Page) => page.getByRole("button", { name: "Scenes", exact: true }).first().click();
const byThread = (page: Page) => page.getByRole("button", { name: "By thread", exact: true });
const look = (page: Page) => page.getByRole("region", { name: "Scenes by thread" });
const names = (page: Page) => look(page).locator(".thread-name h3");
const dot = (page: Page, name: string) => look(page).getByRole("button", { name, exact: true });
const words = (count: number) => Array(count).fill("word").join(" ") + ".";

async function add(request: APIRequestContext, path: string, data: object) {
  const response = await request.post(`${API}/api/projects/${path}`, { data });
  expect(response.ok()).toBe(true);
  return response.json();
}

/** Two chapters of text with a passage that has no card, a planned card and an unassigned one. */
async function threadedNovel(request: APIRequestContext) {
  const novel = await newChapter(request, [words(10), words(300), words(20)].join("\n\n***\n\n"));
  const second = await add(request, `${novel.projectId}/chapters`, { title: "The storm" });
  const saved = await request.put(`${API}/api/chapters/${second.id}`, { data: { content: [words(1200), words(30), words(5)].join("\n\n***\n\n"), baseVersion: 0 } });
  expect(saved.ok()).toBe(true);
  const debt = await add(request, `${novel.projectId}/threads`, { name: "The debt" });
  const romance = await add(request, `${novel.projectId}/threads`, { name: "Mara and Tom" });
  await add(request, `${novel.projectId}/threads`, { name: "The lighthouse" });
  const card = async (title: string, chapterId: string | null, threads: object[], passage?: number) => {
    const scene = await add(request, `${novel.projectId}/scenes`, { chapterId });
    const data = { title, threads, ...(passage === undefined ? {} : { link: { passage_index: passage } }) };
    expect((await request.patch(`${API}/api/scenes/${scene.id}`, { data })).ok()).toBe(true);
  };
  const on = (thread: { id: string }, resolves = false) => ({ id: thread.id, resolves });
  await card("The letter", novel.chapterId, [on(debt), on(romance)], 0);
  await card("The ferry", novel.chapterId, [on(debt)], 2);
  await card("The wreck", second.id, [on(debt, true)], 1);
  await card("A quarrel", second.id, [on(romance)]);
  await card("Someday", null, [on(romance)]);
  return novel;
}

async function openByThread(page: Page, novel: Chapter) {
  await openChapter(page, novel);
  await openScenes(page);
  await byThread(page).click();
  await expect(names(page)).toHaveText(["The debt", "Mara and Tom", "The lighthouse"]);
}

test.describe("on a wide screen", () => {
  // Wide enough for the views to be buttons in the bar.
  test.use({ viewport: { width: 1600, height: 900 } });

  test("shows each thread's scenes in reading order, and opens a card from the keyboard", async ({ page, request }) => {
    await openByThread(page, await threadedNovel(request));
    const row = (name: string) => look(page).locator(".thread-row").filter({ has: page.getByRole("heading", { name, exact: true }) });
    await expect(row("The debt").getByText("3 scenes. Longest gap 1,200 words, before The wreck in chapter 2. Resolved in chapter 2, 5 words before the end.", { exact: true })).toBeVisible();
    await expect(row("Mara and Tom").getByText("3 scenes. Not resolved; last seen in chapter 1, 1,555 words before the end.", { exact: true })).toBeVisible();
    await expect(row("The lighthouse").getByText(/^No scenes yet\./)).toBeVisible();
    await expect(row("The lighthouse").getByRole("button")).toHaveCount(0);

    // A column for every scene, with or without a card, in reading order.
    await expect(look(page).locator(".thread-chapter > p")).toHaveText(["1. Chapter 1", "2. The storm", "Unassigned"]);
    await expect(look(page).locator(".thread-scene-names span")).toHaveText(["The letter", "No card", "The ferry", "No card", "The wreck", "No card", "A quarrel", "Someday"]);
    const x = async (name: string) => (await dot(page, name).boundingBox())!.x;
    expect(await x("The debt, in The letter, chapter 1")).toBe(await x("Mara and Tom, in The letter, chapter 1"));
    const cell = (await dot(page, "The debt, in The letter, chapter 1").boundingBox())!.width;
    expect(await x("The debt, in The ferry, chapter 1") - await x("The debt, in The letter, chapter 1")).toBeCloseTo(2 * cell, 0);
    // The list a screen reader gets has the words between scenes.
    await expect(row("The debt").getByRole("listitem")).toHaveCount(3);
    await expect(row("The debt").getByRole("listitem").nth(1)).toContainText("300 words between");

    // Tab goes from scene to scene, then to the next thread. Enter opens the card.
    await dot(page, "The debt, in The ferry, chapter 1").focus();
    await page.keyboard.press("Tab");
    await expect(dot(page, "The debt, in The wreck, chapter 2, resolved here")).toBeFocused();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(dot(page, "Mara and Tom, in A quarrel, chapter 2, not in the text")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(dot(page, "Mara and Tom, in Someday, not in a chapter")).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Enter");
    await expect(page.locator(".scene-selected").filter({ hasText: "A quarrel" })).toBeFocused();
    await expect(byThread(page)).toHaveAttribute("aria-pressed", "false");

    // The same card again: the button still leads to it.
    await byThread(page).click();
    await dot(page, "Mara and Tom, in A quarrel, chapter 2, not in the text").click();
    await expect(page.locator(".scene-selected").filter({ hasText: "A quarrel" })).toBeFocused();
  });

  test("keeps the thread names in place as the grid scrolls sideways, and a focused dot clear of them", async ({ page, request }) => {
    const novel = await newChapter(request, Array.from({ length: 60 }, (_, i) => `Passage number ${i + 1}.`).join("\n\n***\n\n"));
    const thread = await add(request, `${novel.projectId}/threads`, { name: "The debt" });
    for (const [title, passage] of [["First", 0], ["Middle", 30], ["Last", 59]] as const) {
      const scene = await add(request, `${novel.projectId}/scenes`, { chapterId: novel.chapterId });
      expect((await request.patch(`${API}/api/scenes/${scene.id}`, { data: { title, threads: [{ id: thread.id, resolves: false }], link: { passage_index: passage } } })).ok()).toBe(true);
    }
    await openChapter(page, novel);
    await openScenes(page);
    await byThread(page).click();
    const name = look(page).locator(".thread-name");
    const before = (await name.boundingBox())!;
    await dot(page, "The debt, in Last, chapter 1").focus();
    const scrolled = () => look(page).locator(".thread-scroll").evaluate((element) => element.scrollLeft);
    await expect.poll(scrolled).toBeGreaterThan(0);
    expect((await name.boundingBox())!.x).toBe(before.x);
    for (const title of ["Middle", "First"]) {
      await page.keyboard.press("Shift+Tab");
      const target = dot(page, `The debt, in ${title}, chapter 1`);
      await expect(target).toBeFocused();
      expect((await target.boundingBox())!.x).toBeGreaterThanOrEqual(before.x + before.width);
    }
  });

  test("adds, renames, reorders and deletes threads", async ({ page, request }) => {
    const novel = await threadedNovel(request);
    await openByThread(page, novel);
    const toggle = look(page).getByRole("button", { name: "Threads", exact: true });
    await toggle.click();
    const list = page.getByRole("region", { name: "Threads", exact: true });

    await list.getByLabel("New thread").fill("The storm glass");
    await list.getByLabel("New thread").press("Enter");
    await expect(names(page)).toHaveText(["The debt", "Mara and Tom", "The lighthouse", "The storm glass"]);
    await expect(list.getByLabel("New thread")).toHaveValue("");
    await expect(list.getByLabel("New thread")).toBeFocused();

    // A name already taken is refused beside the thread, and Escape gives up.
    await list.getByRole("button", { name: "Edit The lighthouse" }).click();
    const field = list.getByLabel("New name for The lighthouse");
    await expect(field).toBeFocused();
    await field.fill("the DEBT");
    await field.press("Enter");
    await expect(list.getByRole("alert")).toHaveText("This novel already has a thread called “The debt”. Choose another name.");
    await expect(field).toBeFocused();
    await field.press("Escape");
    await expect(list.getByRole("alert")).toHaveCount(0);
    await list.getByRole("button", { name: "Edit The lighthouse" }).click();
    await field.fill("The keeper");
    await list.getByRole("button", { name: "Save", exact: true }).click();
    await expect(names(page)).toHaveText(["The debt", "Mara and Tom", "The keeper", "The storm glass"]);
    await expect(list.getByRole("button", { name: "Edit The keeper" })).toBeFocused();

    // A note, which shows under the name. Escape asks before dropping one being written.
    await list.getByRole("button", { name: "Edit The keeper" }).click();
    const note = list.getByLabel("Note on The keeper");
    await note.fill("He knows who lit the lamp.\nTell the reader last.");
    const colour = (el: HTMLElement) => getComputedStyle(el).color;
    expect(await note.evaluate(colour)).toBe(await list.getByLabel("New name for The keeper").evaluate(colour));
    page.once("dialog", (dialog) => void dialog.dismiss());
    await note.press("Escape");
    await expect(note).toHaveValue("He knows who lit the lamp.\nTell the reader last.");
    await list.getByRole("button", { name: "Save", exact: true }).click();
    await expect(list.locator(".thread-note")).toHaveText("He knows who lit the lamp.\nTell the reader last.");
    await expect(names(page)).toHaveText(["The debt", "Mara and Tom", "The keeper", "The storm glass"]);
    const kept = await (await request.get(`${API}/api/projects/${novel.projectId}/threads`)).json();
    expect(kept.map((thread: { note: string }) => thread.note)).toEqual(["", "", "He knows who lit the lamp.\nTell the reader last.", ""]);

    // Up to the top, by keyboard: focus stays on the thread that moved.
    await list.getByRole("button", { name: "Move The keeper up" }).focus();
    await page.keyboard.press("Enter");
    await expect(names(page)).toHaveText(["The debt", "The keeper", "Mara and Tom", "The storm glass"]);
    await expect(list.getByRole("button", { name: "Move The keeper up" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(names(page)).toHaveText(["The keeper", "The debt", "Mara and Tom", "The storm glass"]);
    await expect(list.getByRole("button", { name: "Move The keeper down" })).toBeFocused();

    page.once("dialog", (dialog) => void dialog.dismiss());
    await list.getByRole("button", { name: "Delete The debt" }).click();
    await expect(names(page)).toHaveCount(4);
    let asked = "";
    page.once("dialog", (dialog) => { asked = dialog.message(); void dialog.accept(); });
    await list.getByRole("button", { name: "Delete The debt" }).click();
    await expect(names(page)).toHaveText(["The keeper", "Mara and Tom", "The storm glass"]);
    expect(asked).toBe("Delete “The debt”? Its 3 scene cards stay, without this thread.");
    await expect(list.getByRole("button", { name: "Edit Mara and Tom" })).toBeFocused();

    // Its cards are still there, without it, now and after a reload.
    const letter = page.locator(".scene-card").filter({ hasText: "The letter" });
    await byThread(page).click();
    await expect(letter.getByText("Threads: Mara and Tom", { exact: true })).toBeVisible();
    await expect(page.locator(".scene-card").filter({ hasText: "The wreck" })).toBeVisible();
    await page.reload();
    await openScenes(page);
    await expect(letter.getByText("Threads: Mara and Tom", { exact: true })).toBeVisible();
    await byThread(page).click();
    await expect(names(page)).toHaveText(["The keeper", "Mara and Tom", "The storm glass"]);
  });

  test("shows the list as it is when it was changed somewhere else", async ({ page, request }) => {
    const novel = await threadedNovel(request);
    await openByThread(page, novel);
    await look(page).getByRole("button", { name: "Threads", exact: true }).click();
    const list = page.getByRole("region", { name: "Threads", exact: true });
    await add(request, `${novel.projectId}/threads`, { name: "From the tablet" });
    await list.getByRole("button", { name: "Move The debt down" }).click();
    await expect(list.getByRole("alert")).toHaveText("The threads were changed somewhere else, so this change wasn't made. Check the list and try again.");
    await expect(names(page)).toHaveText(["The debt", "Mara and Tom", "The lighthouse", "From the tablet"]);
    await list.getByRole("button", { name: "Move The debt down" }).click();
    await expect(names(page)).toHaveText(["Mara and Tom", "The debt", "The lighthouse", "From the tablet"]);
    await expect(list.getByRole("alert")).toHaveCount(0);
  });

  test("starts a novel's first thread", async ({ page, request }) => {
    await openChapter(page, await newChapter(request, "The ferry left at dusk."));
    await openScenes(page);
    await byThread(page).click();
    await expect(look(page).getByText("No threads yet. Add one, such as a subplot or a secret, then tick it on the scene cards that carry it.")).toBeVisible();
    await look(page).getByLabel("New thread").fill("The debt");
    await look(page).getByRole("button", { name: "Add a thread" }).click();
    await expect(names(page)).toHaveText(["The debt"]);
    page.once("dialog", (dialog) => void dialog.accept());
    await look(page).getByRole("button", { name: "Delete The debt" }).click();
    await expect(look(page).getByText(/^No threads yet\./)).toBeVisible();
    await expect(look(page).getByLabel("New thread")).toBeFocused();
  });

  test("works offline from the lists on this device, where threads can't be changed", async ({ page, context, request }) => {
    const novel = await threadedNovel(request);
    await openByThread(page, novel);
    // A thread deleted here is gone from this device's copy too.
    await look(page).getByRole("button", { name: "Threads", exact: true }).click();
    page.once("dialog", (dialog) => void dialog.accept());
    await look(page).getByRole("button", { name: "Delete Mara and Tom" }).click();
    await expect(names(page)).toHaveText(["The debt", "The lighthouse"]);

    await context.setOffline(true);
    await page.getByRole("button", { name: "Corkboard", exact: true }).first().click();
    await openScenes(page);
    const letter = page.locator(".scene-card").filter({ hasText: "The letter" });
    await expect(letter.getByText("Threads: The debt", { exact: true })).toBeVisible();
    await byThread(page).click();
    await expect(names(page)).toHaveText(["The debt", "The lighthouse"]);
    await expect(look(page).getByText("Offline: showing the threads and scene cards kept on this device. Reconnect to change threads.")).toBeVisible();
    await expect(look(page).getByText(/^3 scenes\. Longest gap 1,200 words/)).toBeVisible();
    await look(page).getByRole("button", { name: "Threads", exact: true }).click();
    const list = page.getByRole("region", { name: "Threads", exact: true });
    for (const name of ["Edit The debt", "Move The debt down", "Delete The debt"]) await expect(list.getByRole("button", { name })).toBeDisabled();
    await expect(list.getByLabel("New thread")).toBeDisabled();
    await expect(list.getByText("Reconnect to add a thread.")).toBeVisible();
    await dot(page, "The debt, in The ferry, chapter 1").click();
    await expect(page.locator(".scene-card").filter({ hasText: "The ferry" })).toBeFocused();
    await context.setOffline(false);
  });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("lists each thread's scenes with the words between them", async ({ page, request }) => {
    const novel = await threadedNovel(request);
    await page.addInitScript(([key]) => sessionStorage.setItem(key, "scenes"), [`lantern:view:${novel.projectId}`]);
    await page.goto(`/#/p/${novel.projectId}/${novel.chapterId}`);
    await byThread(page).click();
    const debt = look(page).getByRole("list", { name: "Scenes in The debt" }).getByRole("listitem");
    await expect(debt).toHaveText(["The letterChapter 1", "300 words betweenThe ferryChapter 1", "1,200 words betweenThe wreckChapter 2 · Resolved here"]);
    await expect(debt.nth(2).getByText("1,200 words between")).toBeVisible();
    await expect(look(page).locator(".thread-head")).toBeHidden();
    const [first, second] = [(await debt.nth(0).boundingBox())!, (await debt.nth(1).boundingBox())!];
    expect(second.y).toBeGreaterThanOrEqual(first.y + first.height);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await debt.nth(2).getByRole("button").click();
    await expect(page.locator(".scene-card").filter({ hasText: "The wreck" })).toBeFocused();
  });
});

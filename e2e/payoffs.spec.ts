// Payoffs in Scenes (docs/design/payoffs.md, step 2).
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, newChapter, openChapter, type Chapter } from "./lantern";

const openScenes = (page: Page) => page.getByRole("button", { name: "Scenes", exact: true }).first().click();
const toggle = (page: Page) => page.getByRole("button", { name: "Payoffs", exact: true });
const look = (page: Page) => page.getByRole("region", { name: "Plants and payoffs", exact: true });
const group = (page: Page, name: string) => look(page).getByRole("region", { name, exact: true });
const item = (page: Page, name: string) => look(page).locator(".thread-list > li").filter({ has: page.getByRole("heading", { name, exact: true }) });
const headings = (page: Page) => look(page).locator("section > h3");
const knows = (page: Page) => look(page).getByLabel("What does the reader know by…").getByRole("combobox");
const words = (count: number) => Array(count).fill("word").join(" ") + ".";

async function add(request: APIRequestContext, path: string, data: object) {
  const response = await request.post(`${API}/api/projects/${path}`, { data });
  expect(response.ok()).toBe(true);
  return response.json();
}

/** Two chapters of text, a planned card and an unassigned one, with an item in every group. */
async function plantedNovel(request: APIRequestContext) {
  const novel = await newChapter(request, [words(10), words(300)].join("\n\n***\n\n"));
  const second = await add(request, `${novel.projectId}/chapters`, { title: "The storm" });
  const saved = await request.put(`${API}/api/chapters/${second.id}`, { data: { content: [words(30), words(1200)].join("\n\n***\n\n"), baseVersion: 0 } });
  expect(saved.ok()).toBe(true);
  const ids: Record<string, string> = {};
  for (const name of ["The key", "Tom's lie", "The bell", "The map", "The ghost", "The ring"]) ids[name] = (await add(request, `${novel.projectId}/payoffs`, { name })).id;
  expect((await request.patch(`${API}/api/payoffs/${ids["The ghost"]}`, { data: { left_open: true } })).ok()).toBe(true);
  const card = async (title: string, chapterId: string | null, marks: Record<string, string>, passage?: number) => {
    const scene = await add(request, `${novel.projectId}/scenes`, { chapterId });
    const payoffs = Object.entries(marks).map(([name, role]) => ({ id: ids[name], role }));
    const data = { title, payoffs, ...(passage === undefined ? {} : { link: { passage_index: passage } }) };
    expect((await request.patch(`${API}/api/scenes/${scene.id}`, { data })).ok()).toBe(true);
  };
  await card("The letter", novel.chapterId, { "The key": "plant", "Tom's lie": "plant", "The bell": "pay", "The ghost": "plant" }, 0);
  await card("The wreck", second.id, { "The key": "remind", "Tom's lie": "pay", "The bell": "plant" }, 0);
  await card("A quarrel", second.id, { "The key": "remind", "The map": "remind" });
  await card("Someday", null, { "The ring": "plant", "The key": "pay" });
  return { ...novel, second: second.id as string };
}

async function openPayoffs(page: Page, novel: Chapter) {
  await openChapter(page, novel);
  await openScenes(page);
  await toggle(page).click();
  await expect(look(page)).toBeVisible();
}

test.describe("on a wide screen", () => {
  // Wide enough for the views to be buttons in the bar.
  test.use({ viewport: { width: 1600, height: 900 } });

  test("lists each item by how it stands, and opens a card from the keyboard", async ({ page, request }) => {
    await openPayoffs(page, await plantedNovel(request));
    await expect(headings(page)).toHaveText(["Paid off too soon", "Never planted", "Not paid off", "Left open", "Paid off", "Not in a scene yet"]);
    const places = (name: string) => item(page, name).locator(".payoff-places");
    await expect(places("The key")).toHaveText("Planted in The letter, chapter 1. Reminded in The wreck, chapter 2, and A quarrel, chapter 2 (planned). Not paid off; 1,200 words to the end. Also on Someday, not in a chapter yet.");
    await expect(places("Tom's lie")).toHaveText("Planted in The letter, chapter 1. Paid off in The wreck, chapter 2.");
    await expect(places("The bell")).toHaveText("Paid off in The letter, chapter 1. Planted in The wreck, chapter 2. Paid off before it's planted.");
    await expect(places("The map")).toHaveText("Reminded in A quarrel, chapter 2 (planned). No scene plants it.");
    await expect(places("The ghost")).toHaveText("Planted in The letter, chapter 1. Left open on purpose.");
    await expect(places("The ring")).toHaveText("On Someday, not in a chapter yet.");

    // By thread and Payoffs are two looks: one replaces the other.
    const byThread = page.getByRole("button", { name: "By thread", exact: true });
    await byThread.click();
    await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");
    await expect(look(page)).toHaveCount(0);
    await toggle(page).focus();
    await page.keyboard.press("Enter");
    await expect(byThread).toHaveAttribute("aria-pressed", "false");

    await item(page, "The key").getByRole("button", { name: "Delete The key" }).focus();
    await page.keyboard.press("Tab");
    await expect(item(page, "The key").getByRole("button", { name: "The letter", exact: true })).toBeFocused();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect(page.locator(".scene-selected").filter({ hasText: "The wreck" })).toBeFocused();
    await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");
  });

  test("says what the reader knows by a scene, from the chapter open in Write", async ({ page, request }) => {
    const novel = await plantedNovel(request);
    await openPayoffs(page, novel);
    const planted = look(page).getByRole("list", { name: "Planted by then", exact: true }).getByRole("listitem");
    const paid = look(page).getByRole("list", { name: "Already paid off by then" }).getByRole("listitem");
    await expect(knows(page).locator("option:checked")).toHaveText("The letter");
    await expect(planted).toHaveText(["The key", "Tom's lie", "The ghost"]);
    await expect(paid).toHaveCount(0);
    await knows(page).selectOption("The wreck");
    await expect(planted).toHaveText(["The key", "The ghost"]);
    await expect(paid).toHaveText(["Tom's lie", "The bell"]);

    await page.getByRole("button", { name: "Write", exact: true }).first().click();
    await openChapter(page, { projectId: novel.projectId, chapterId: novel.second });
    await openScenes(page);
    await toggle(page).click();
    await expect(knows(page).locator("option:checked")).toHaveText("A quarrel (planned)");
  });

  test("changes, leaves open and deletes an item, keeping the keyboard's place", async ({ page, request }) => {
    const novel = await plantedNovel(request);
    await openPayoffs(page, novel);
    await item(page, "The key").getByRole("button", { name: "Edit The key" }).click();
    const name = look(page).getByLabel("New name for The key");
    await expect(name).toBeFocused();
    await name.fill("the MAP");
    await name.press("Enter");
    await expect(look(page).getByRole("alert")).toHaveText("This novel already has “The map” in its plants and payoffs. Choose another name.");
    await name.fill("The brass key");
    await look(page).getByLabel("Note on The key").fill("It opens the lamp room.");
    await look(page).getByRole("button", { name: "Save", exact: true }).click();
    await expect(item(page, "The brass key").getByText("It opens the lamp room.")).toBeVisible();
    await expect(look(page).getByRole("button", { name: "Edit The brass key" })).toBeFocused();

    const open = look(page).getByRole("button", { name: "Leave open on purpose: The brass key" });
    await open.focus();
    await page.keyboard.press("Enter");
    await expect(group(page, "Left open").getByRole("heading", { name: "The brass key" })).toBeVisible();
    await expect(open).toHaveAttribute("aria-pressed", "true");
    await expect(open).toBeFocused();
    // The group it was alone in goes.
    await expect(headings(page).filter({ hasText: "Not paid off" })).toHaveCount(0);
    await page.keyboard.press("Enter");
    await expect(group(page, "Not paid off").getByRole("heading", { name: "The brass key" })).toBeVisible();

    page.once("dialog", (dialog) => void dialog.dismiss());
    await look(page).getByRole("button", { name: "Delete The brass key" }).click();
    await expect(item(page, "The brass key")).toBeVisible();
    let asked = "";
    page.once("dialog", (dialog) => { asked = dialog.message(); void dialog.accept(); });
    await look(page).getByRole("button", { name: "Delete The brass key" }).click();
    await expect(item(page, "The brass key")).toHaveCount(0);
    expect(asked).toBe("Delete “The brass key”? Its 4 scene cards stay, without it.");
    await expect(look(page).getByRole("button", { name: "Edit The ghost" })).toBeFocused();
    await toggle(page).click();
    await expect(page.locator(".scene-card").filter({ hasText: "The wreck" }).getByText("Plants: The bell. Pays off: Tom's lie", { exact: true })).toBeVisible();

    // One deleted somewhere else: the list is shown as it is now.
    await toggle(page).click();
    const list: { id: string; name: string }[] = await (await request.get(`${API}/api/projects/${novel.projectId}/payoffs`)).json();
    expect((await request.delete(`${API}/api/payoffs/${list.find((entry) => entry.name === "The map")!.id}`)).ok()).toBe(true);
    await look(page).getByRole("button", { name: "Leave open on purpose: The map" }).click();
    await expect(look(page).getByRole("alert")).toHaveText("The plants and payoffs were changed somewhere else, so this change wasn't made. Check the list and try again.");
    await expect(item(page, "The map")).toHaveCount(0);
  });

  test("starts empty, and works offline from the cards on this device", async ({ page, context, request }) => {
    const empty = await newChapter(request, "The ferry left at dusk.");
    await openPayoffs(page, empty);
    await expect(look(page).getByText("Nothing to pay off yet. Add a clue, a secret or a promise on the scene card that plants it.")).toBeVisible();

    const novel = await plantedNovel(request);
    await openPayoffs(page, novel);
    page.once("dialog", (dialog) => void dialog.accept());
    await look(page).getByRole("button", { name: "Delete The map" }).click();
    await expect(item(page, "The map")).toHaveCount(0);
    await context.setOffline(true);
    await page.getByRole("button", { name: "Corkboard", exact: true }).first().click();
    await openScenes(page);
    await toggle(page).click();
    await expect(look(page).getByText("Offline: showing the plants, payoffs and scene cards kept on this device. Reconnect to change them.")).toBeVisible();
    await expect(headings(page)).toHaveText(["Paid off too soon", "Not paid off", "Left open", "Paid off", "Not in a scene yet"]);
    await expect(item(page, "The key")).toContainText("Not paid off; 1,200 words to the end.");
    for (const name of ["Edit The key", "Leave open on purpose: The key", "Delete The key"]) await expect(look(page).getByRole("button", { name })).toBeDisabled();
    await knows(page).selectOption("The wreck");
    await expect(look(page).getByRole("list", { name: "Already paid off by then" }).getByRole("listitem")).toHaveText(["Tom's lie", "The bell"]);
    await item(page, "The key").getByRole("button", { name: "The letter", exact: true }).click();
    await expect(page.locator(".scene-card").filter({ hasText: "The letter" })).toBeFocused();
    await context.setOffline(false);
  });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("fits the list and opens a card", async ({ page, request }) => {
    const novel = await plantedNovel(request);
    await page.addInitScript(([key]) => sessionStorage.setItem(key, "scenes"), [`lantern:view:${novel.projectId}`]);
    await page.goto(`/#/p/${novel.projectId}/${novel.chapterId}`);
    await toggle(page).click();
    await expect(item(page, "The key")).toBeVisible();
    await expect(knows(page)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await item(page, "Tom's lie").getByRole("button", { name: "The wreck", exact: true }).click();
    await expect(page.locator(".scene-card").filter({ hasText: "The wreck" })).toBeFocused();
  });
});

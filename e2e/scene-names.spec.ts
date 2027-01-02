// Names on scene cards that mean the same Story Guide entry count as one person.
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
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

/** A novel with a card called The ferry, three entries, and Scenes open. */
async function openCard(page: Page, request: APIRequestContext, card: Record<string, string> = {}) {
  const novel = await newChapter(request, "Rain fell on the roof.");
  const project = `${API}/api/projects/${novel.projectId}`;
  for (const data of [
    { kind: "character", name: "Mara Hale", aliases: ["Mara"], body: "Keeps the lamps." },
    { kind: "character", name: "Reed, Tom", aliases: ["Tom Reed"] },
    { kind: "place", name: "Marsh End" },
  ]) expect((await request.post(`${project}/bible`, { data })).ok()).toBe(true);
  const scene = await (await request.post(`${project}/scenes`, { data: { chapterId: null } })).json();
  expect((await request.patch(`${API}/api/scenes/${scene.id}`, { data: { title: "The ferry", ...card } })).ok()).toBe(true);
  await page.addInitScript((key) => sessionStorage.setItem(key, "scenes"), `lantern:view:${novel.projectId}`);
  await page.goto(`/#/p/${novel.projectId}/${novel.chapterId}`);
  const found = page.locator(".scene-card").filter({ hasText: "The ferry" });
  await expect(found).toBeVisible({ timeout: 15_000 });
  return { project, edit: () => found.getByRole("button", { name: "Edit", exact: true }) };
}
// The menus on the page have options of their own.
const options = (page: Page) => page.locator(".name-suggestions").getByRole("option");
const field = (page: Page, name: string | RegExp) => page.getByRole("combobox", { name });

test("chooses names with the keyboard, and leaves a new name as it's typed", async ({ page, request }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const { edit } = await openCard(page, request);
  await edit().click();

  // Characters come first in POV, places in Location.
  const pov = field(page, "POV");
  await pov.pressSequentially("mar");
  await expect(options(page)).toHaveText(["Mara HaleCharacter", "Marsh EndPlace"]);
  // Escape closes the list, not the card.
  await pov.press("Escape");
  await expect(options(page)).toHaveCount(0);
  await expect(pov).toHaveValue("mar");
  await pov.press("ArrowDown");
  await pov.press("ArrowDown");
  await expect(page.locator(".name-suggestions").getByRole("option", { selected: true })).toContainText("Mara Hale");
  await pov.press("Enter");
  await expect(pov).toHaveValue("Mara Hale");
  await expect(options(page)).toHaveCount(0);

  // Tab with nothing chosen moves on and keeps what was typed.
  const place = field(page, "Location");
  await place.pressSequentially("mar");
  await expect(options(page).first()).toContainText("Marsh End");
  await place.press("Tab");
  await expect(place).toHaveValue("mar");
  await expect(place).not.toBeFocused();
  await place.fill("");

  // Several characters: each name on its own, and one with a comma goes in by another of its names.
  const characters = field(page, /^Characters/);
  await characters.pressSequentially("Mara, Wren");
  await characters.press("Home");
  await characters.press("ArrowDown");
  await characters.press("ArrowDown");
  await characters.press("Tab");
  await expect(characters).toHaveValue("Mara Hale, Wren");
  await characters.press("End");
  await characters.pressSequentially(", reed");
  await expect(options(page)).toHaveText(["Tom ReedCharacter"]);
  await characters.press("ArrowDown");
  await characters.press("Enter");
  await expect(characters).toHaveValue("Mara Hale, Wren, Tom Reed");

  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("POV: Mara Hale · Characters: Mara Hale, Wren, Tom Reed", { exact: true })).toBeVisible();
});

test("opens a name's entry beside the cards, and adds a new name to the Story Guide", async ({ page, request }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const { project, edit } = await openCard(page, request, { pov: "Mara", characters: "Mara, Wren", location: "The quay" });

  await page.getByRole("button", { name: "Mara", exact: true }).first().click();
  const peek = page.getByRole("complementary", { name: "Story Guide: Mara Hale" });
  await expect(peek).toContainText("Keeps the lamps.");
  await page.keyboard.press("Escape");
  await expect(peek).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Wren", exact: true })).toHaveCount(0);

  await edit().click();
  await page.getByLabel("Summary").fill("Not saved yet.");
  await page.getByRole("button", { name: "Add to the Story Guide: Wren" }).click();
  await expect(page.getByRole("button", { name: "Add to the Story Guide: Wren" })).toHaveCount(0);
  await page.getByRole("button", { name: "Add to the Story Guide: The quay" }).click();
  await expect(page.getByText("Added The quay to the Story Guide as a place.")).toBeAttached();
  // The card is still open, with what was typed.
  await expect(page.getByLabel("Summary")).toHaveValue("Not saved yet.");
  const entries: { name: string; kind: string }[] = await (await request.get(`${project}/bible`)).json();
  expect(entries.filter((e) => ["Wren", "The quay"].includes(e.name)).map((e) => [e.name, e.kind]).sort()).toEqual([["The quay", "place"], ["Wren", "character"]]);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("button", { name: "Wren", exact: true }).click();
  await expect(page.getByRole("complementary", { name: "Story Guide: Wren" })).toBeVisible();
});

test("suggests names offline, but can't add one", async ({ page, context, request }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const { edit } = await openCard(page, request, { pov: "Wren" });
  await edit().click();
  const add = page.getByRole("button", { name: "Add to the Story Guide: Wren" });
  await expect(add).toBeEnabled();
  await context.setOffline(true);
  await expect(add).toBeDisabled();
  await field(page, "Location").pressSequentially("marsh");
  await options(page).first().click();
  await expect(field(page, "Location")).toHaveValue("Marsh End");
  await context.setOffline(false);
});

/** A novel whose entry Mara is on two cards and in two links, with her entry open. */
async function openMara(page: Page, request: APIRequestContext) {
  const novel = await newChapter(request, "[[Mara]] left at dusk.\n\n***\n\nThey saw [[Mara|her]] on the quay.");
  const project = `${API}/api/projects/${novel.projectId}`;
  const entry = await (await request.post(`${project}/bible`, { data: { kind: "character", name: "Mara" } })).json();
  for (const [data, chapterId] of [
    [{ title: "Someday", characters: "Mara, Tom" }, null],
    [{ title: "The quay", pov: "Tom", characters: "mara", link: { passage_index: 1 } }, novel.chapterId],
    [{ title: "The ferry", pov: "Mara", link: { passage_index: 0 } }, novel.chapterId],
    [{ title: "Elsewhere", pov: "Tom" }, novel.chapterId],
  ] as const) {
    const scene = await (await request.post(`${project}/scenes`, { data: { chapterId } })).json();
    expect((await request.patch(`${API}/api/scenes/${scene.id}`, { data })).ok()).toBe(true);
  }
  const { chapters } = await (await request.get(project)).json();
  await openChapter(page, novel);
  await page.getByRole("button", { name: "Story Guide", exact: true }).first().click();
  await page.locator(".bible-item").filter({ hasText: "Mara" }).click();
  return { project, entryId: entry.id as string, chapter: chapters[0].title as string };
}
const entryScenes = (page: Page) => page.getByRole("region", { name: "Scenes", exact: true });

test("lists an entry's scenes in reading order, offline too, and opens a card", async ({ page, context, request }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const { chapter } = await openMara(page, request);
  const scenes = entryScenes(page);
  await expect(scenes).toContainText("Point of view in 1, in 2 more, set here 0");
  const rows = [`The ferry${chapter}`, `The quay${chapter}`, "Somedayplanned"];
  await expect(scenes.getByRole("button")).toHaveText(rows);

  // From the list kept on this device.
  await context.setOffline(true);
  await page.getByRole("button", { name: "Analytics", exact: true }).first().click();
  await page.getByRole("button", { name: "Story Guide", exact: true }).first().click();
  await expect(scenes.getByRole("button")).toHaveText(rows);
  await context.setOffline(false);

  await scenes.getByRole("button", { name: /The quay/ }).click();
  await expect(page.locator(".scene-card.scene-selected")).toContainText("The quay");
});

test("offers to keep an entry's old name when it's renamed", async ({ page, request }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const { project, entryId } = await openMara(page, request);
  const name = page.getByLabel("Name", { exact: true });
  const line = page.getByText("3 scene cards and 2 links still say “Mara”.");
  await expect(entryScenes(page).getByRole("button")).toHaveCount(3);
  await name.fill("Mara Hale");
  await name.press("Enter");
  await expect(line).toBeVisible();
  await expect(entryScenes(page)).toContainText("No scene card names Mara Hale yet.");

  // Leaving the entry forgets it, and so does giving the old name back.
  await page.getByRole("button", { name: "Timeline", exact: true }).first().click();
  await page.getByRole("button", { name: "Story Guide", exact: true }).first().click();
  await expect(name).toHaveValue("Mara Hale");
  await expect(line).toHaveCount(0);
  await name.fill("Mara");
  await name.press("Enter");
  await expect(entryScenes(page).getByRole("button")).toHaveCount(3);
  await name.fill("Mara Vale");
  await name.press("Enter");
  await page.getByRole("button", { name: "Keep “Mara” as another name" }).click();
  await expect(line).toHaveCount(0);
  await expect(page.getByLabel("Also called")).toHaveValue("Mara");
  await expect(entryScenes(page).getByRole("button")).toHaveCount(3);
  const entries: { id: string; name: string; aliases: string[] }[] = await (await request.get(`${project}/bible`)).json();
  expect(entries.find((e) => e.id === entryId)).toMatchObject({ name: "Mara Vale", aliases: ["Mara"] });
});

test("lists a novel's scenes on a series entry, and leaves an old name alone once it finds that entry", async ({ page, request }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const { project } = await openMara(page, request);
  const title = `Saga ${Date.now()}`;
  const list: { id: string; title: string }[] = await (await request.post(`${API}/api/series`, { data: { title } })).json();
  const series = list.find((s) => s.title === title)!;
  expect((await request.post(`${API}/api/series/${series.id}/entries`, { data: { kind: "character", name: "Mara" } })).ok()).toBe(true);
  expect((await request.put(`${project}/series`, { data: { series_id: series.id } })).ok()).toBe(true);
  await page.reload();
  await page.getByRole("button", { name: "Story Guide", exact: true }).first().click();
  const items = page.locator(".bible-item").filter({ hasText: "Mara" });
  await expect(items).toHaveCount(2);

  // The novel's own Mara has the cards until she's renamed. Then they find the series' Mara.
  await items.first().click();
  await expect(entryScenes(page).getByRole("button")).toHaveCount(3);
  const name = page.getByLabel("Name", { exact: true });
  await name.fill("Wren");
  await name.press("Enter");
  await expect(entryScenes(page)).toContainText("No scene card names Wren yet.");
  await expect(page.locator(".entry-status")).toContainText("Saved");
  await page.waitForTimeout(500); // Time for the chapters to be read, which the line waits for.
  await expect(page.getByText(/still says? “Mara”/)).toHaveCount(0);

  await items.click();
  await expect(entryScenes(page)).toContainText("Point of view in 1, in 2 more, set here 0");
  await entryScenes(page).getByRole("button", { name: /The ferry/ }).click();
  await expect(page.locator(".scene-card.scene-selected")).toContainText("The ferry");
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  test("chooses a name by touch and keeps the keyboard in the field", async ({ page, request }) => {
    const { edit } = await openCard(page, request);
    await edit().tap();
    const characters = field(page, /^Characters/);
    await characters.tap();
    await page.keyboard.type("Wren, mar");
    await options(page).first().tap();
    await expect(characters).toHaveValue("Wren, Mara Hale");
    await expect(characters).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
});

test("says how old people are in dated scenes, offline too, and flags one before they were born", async ({ page, request, context }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const novel = await newChapter(request, "Rain fell on the roof.");
  const project = `${API}/api/projects/${novel.projectId}`;
  for (const data of [{ kind: "character", name: "Mara Hale", aliases: ["Mara"] }, { kind: "character", name: "Tom", born: "14 June 1889" }]) {
    expect((await request.post(`${project}/bible`, { data })).ok()).toBe(true);
  }
  for (const data of [
    { title: "The ferry", pov: "Mara", characters: "Mara, Tom", story_time: "14 June 1888" },
    { title: "The lamp", pov: "Mara", characters: "Tom", story_time: "14 June 1920" },
    { title: "The dream", pov: "Mara" },
  ]) {
    const scene = await (await request.post(`${project}/scenes`, { data: { chapterId: null } })).json();
    expect((await request.patch(`${API}/api/scenes/${scene.id}`, { data })).ok()).toBe(true);
  }
  await openChapter(page, novel);
  const view = (name: string) => page.getByRole("button", { name, exact: true }).first().click();

  // Born saves as it's typed, and says how it was read.
  await view("Story Guide");
  await page.getByRole("button", { name: /Mara Hale/ }).click();
  const born = page.getByLabel("Born");
  await born.fill("the year of the flood");
  await expect(page.getByText("Lantern can't place this, so it won't work out ages.")).toBeVisible();
  await born.fill("June 1862");
  await expect(page.getByText("Read as June 1862")).toBeVisible();
  // Notes typed straight after don't lose it.
  await page.getByLabel("Notes").fill("Keeps the lamps.");
  const stored = async () => (await (await request.get(`${project}/bible`)).json()).find((e: { name: string }) => e.name === "Mara Hale");
  await expect.poll(stored).toMatchObject({ born: "June 1862", body: "Keeps the lamps." });
  const scenes = page.getByRole("region", { name: "Scenes", exact: true });
  await expect(scenes.getByRole("button", { name: /The ferry/ })).toContainText("age 25 or 26");
  await expect(scenes.getByRole("button", { name: /The dream/ })).not.toContainText("age");

  // Out of sight on another kind, and back with the kind, even when it was typed just before.
  await born.fill("14 June 1862");
  await page.getByLabel("Kind").selectOption("note");
  await expect(born).toHaveCount(0);
  await expect.poll(stored).toMatchObject({ kind: "note", born: "14 June 1862" });
  await page.getByLabel("Kind").selectOption("character");
  await expect(born).toHaveValue("14 June 1862");
  await expect.poll(stored).toMatchObject({ kind: "character", born: "14 June 1862" });
  await expect(page.locator(".entry-status")).toHaveText("Saved");

  await view("Scenes");
  const ferry = page.locator(".scene-card").filter({ hasText: "The ferry" });
  await expect(ferry).toContainText("POV: Mara (26) · 14 June 1888 · Characters: Mara (26), Tom (not born yet)");
  await expect(page.locator(".scene-card").filter({ hasText: "The dream" })).not.toContainText("(");

  const timeline = async () => {
    await view("Timeline");
    await expect(page.getByText("1 scene before someone was born.")).toBeVisible();
    await expect(page.locator(".timeline-row").filter({ hasText: "The ferry" })).toContainText("Characters: Mara (26), Tom (not born yet)");
    await expect(page.locator(".timeline-row").filter({ hasText: "The lamp" })).toContainText("Characters: Tom (31)");
  };
  await timeline();
  await view("Story Guide");
  await context.setOffline(true);
  await timeline();
  await page.getByRole("complementary", { name: "Before someone was born" }).getByRole("button", { name: "The ferry" }).click();
  await expect(page.locator(".scene-selected")).toContainText("The ferry");
  await context.setOffline(false);
});

test("a series entry's Born gives ages in its novels, read-only", async ({ page, request }) => {
  const novel = await newChapter(request, "Rain fell on the roof.");
  const list = await (await request.post(`${API}/api/series`, { data: { title: `Saga ${novel.projectId}` } })).json();
  const series = list.find((s: { title: string }) => s.title === `Saga ${novel.projectId}`);
  expect((await request.put(`${API}/api/projects/${novel.projectId}/series`, { data: { series_id: series.id } })).ok()).toBe(true);
  expect((await request.post(`${API}/api/series/${series.id}/entries`, { data: { kind: "character", name: "Ash", born: "34 on Day 1" } })).ok()).toBe(true);
  const scene = await (await request.post(`${API}/api/projects/${novel.projectId}/scenes`, { data: { chapterId: null } })).json();
  expect((await request.patch(`${API}/api/scenes/${scene.id}`, { data: { title: "The crossing", pov: "Ash", story_time: "Day 400" } })).ok()).toBe(true);
  await page.addInitScript((key) => sessionStorage.setItem(key, "bible"), `lantern:view:${novel.projectId}`);
  await page.goto(`/#/p/${novel.projectId}/${novel.chapterId}`);
  await page.getByRole("button", { name: /^Ash/ }).click();
  const card = page.getByRole("article", { name: "Series entry Ash" });
  await expect(card.getByText("Born 34 on Day 1")).toBeVisible();
  await expect(card.getByRole("button", { name: /The crossing/ })).toContainText("age 35 or 36");
});

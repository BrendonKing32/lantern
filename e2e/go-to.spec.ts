// Go to, inside a novel and on the shelf (docs/design/go-to.md).
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, newChapter, openChapter, unique, type Chapter } from "./lantern";

const box = (page: Page) => page.getByRole("dialog", { name: "Go to" });
const field = (page: Page) => box(page).getByRole("combobox", { name: "Go to" });
const results = (page: Page) => box(page).getByRole("option");
const press = (page: Page) => page.keyboard.press("Control+Alt+g");

async function send(request: APIRequestContext, method: "post" | "patch" | "put", path: string, data: object) {
  const response = await request[method](`${API}/api/${path}`, { data });
  expect(response.ok(), `${method} ${path}: ${response.status()} ${await response.text()}`).toBe(true);
  return response.json();
}

/** Show only these novels and series: the other tests' share the shelf. */
async function showOnly(page: Page, lists: { projects: string[]; series?: string[] }) {
  for (const [list, ids] of Object.entries(lists)) {
    await page.route(`**/api/${list}`, async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const response = await route.fetch();
      const all: { id: string }[] = await response.json();
      await route.fulfill({ response, json: all.filter(({ id }) => ids.includes(id)) });
    });
  }
}

/** Two chapters, a card in each and one in neither, entries of the novel's and its series', and threads. */
async function fullNovel(request: APIRequestContext): Promise<Chapter & { second: string }> {
  const novel = await newChapter(request, "Mara found the brass key.\n\nThe harbour was dark.");
  const at = `projects/${novel.projectId}`;
  await send(request, "patch", `chapters/${novel.chapterId}`, { title: "The harbour" });
  const { id: second } = await send(request, "post", `${at}/chapters`, { title: "The storm" });
  await send(request, "put", `chapters/${second}`, { content: "Rain fell on the quay.", baseVersion: 0 });
  for (const [title, chapterId] of [["The ferry", novel.chapterId], ["On the quay", second], ["Someday", null]] as const) {
    const card = await send(request, "post", `${at}/scenes`, { chapterId });
    await send(request, "patch", `scenes/${card.id}`, { title });
  }
  await send(request, "post", `${at}/bible`, { name: "Zoë Hale", kind: "character", aliases: ["Mouse"] });
  const title = `Series ${unique()}`;
  const series = (await send(request, "post", "series", { title })).find((s: { title: string }) => s.title === title);
  await send(request, "put", `${at}/series`, { series_id: series.id });
  await send(request, "post", `series/${series.id}/entries`, { name: "Marazion", kind: "place" });
  await send(request, "post", `${at}/threads`, { name: "The debt" });
  await send(request, "post", `${at}/threads`, { name: "Who lit the lamp" });
  return { ...novel, second };
}

/** Open the box, type, wait for the first result to be this one, and press Enter. */
async function go(page: Page, typed: string, first: string) {
  await press(page);
  await expect(field(page)).toBeFocused();
  await page.keyboard.type(typed);
  await expect(results(page).first()).toHaveText(first);
  await page.keyboard.press("Enter");
  await expect(box(page)).toHaveCount(0);
}

test.beforeEach(({ page }) => showOnly(page, { projects: [] }));

const card = (page: Page) => page.locator(".scene-card.scene-selected");
const thread = (page: Page) => page.getByRole("region", { name: "Scenes by thread" }).locator(".thread-list .is-found");

test("goes to each kind of place from the keyboard alone", async ({ page, request }) => {
  test.slow();
  const novel = await fullNovel(request);
  const text = await openChapter(page, novel);

  await go(page, "storm", "The storm Chapter 2");
  await expect(text).toContainText("Rain fell on the quay.");
  await go(page, "1", "The harbour Chapter 1");
  await expect(text).toContainText("Mara found the brass key.");

  await go(page, "quay", "On the quay Scene · 2. The storm");
  await expect(card(page)).toContainText("On the quay");
  await expect(card(page)).toBeFocused();
  // With Scenes already open: another card, a thread, and back to the card that was selected.
  await go(page, "some", "Someday Scene · Not in a chapter");
  await expect(card(page)).toContainText("Someday");
  await expect(card(page)).toBeFocused();
  await go(page, "lamp", "Who lit the lamp Thread");
  await expect(thread(page)).toContainText("Who lit the lamp");
  await expect(thread(page)).toBeFocused();
  await go(page, "debt", "The debt Thread");
  await expect(thread(page)).toContainText("The debt");
  await go(page, "some", "Someday Scene · Not in a chapter");
  await expect(card(page)).toContainText("Someday");

  await go(page, "mouse", "Zoë Hale, also Mouse Character");
  await expect(page.getByRole("region", { name: "Story Guide" }).locator(".bible-item.is-selected")).toContainText("Zoë Hale");
  await go(page, "time", "Timeline View");
  await expect(page.getByRole("region", { name: "Timeline" }).first()).toBeVisible();
  await go(page, "search", "Search View");
  await expect(page.getByRole("heading", { name: "Search and replace" })).toBeVisible();

  await go(page, "marazion", "Marazion Place · from the series");
  await expect(page).toHaveURL(/#\/series\/[^/]+\/guide\?entry=.+&from=/);
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Marazion");
});

test("moves with the arrows, says what it found and puts the cursor back on Escape", async ({ page, request }) => {
  const novel = await fullNovel(request);
  const text = await openChapter(page, novel);
  await text.click();
  await page.keyboard.press("Control+Home");
  for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowRight");

  await press(page);
  await expect(box(page).getByRole("status")).toContainText("Type part of a name");
  await page.keyboard.type("the");
  await expect(box(page).getByRole("status")).toHaveText("6 places.");
  await expect(results(page).nth(0)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowDown");
  await expect(results(page).nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(field(page)).toHaveAttribute("aria-activedescendant", (await results(page).nth(1).getAttribute("id"))!);
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await expect(results(page).last()).toHaveAttribute("aria-selected", "true");
  // The shortcut again leaves the one box as it is.
  await press(page);
  await expect(field(page)).toHaveValue("the");

  await page.keyboard.press("Escape");
  await expect(box(page)).toHaveCount(0);
  await expect(text).toBeFocused();
  // The editor shows its cursor again a moment after it has the keyboard.
  await expect.poll(() => page.evaluate(() => getSelection()?.rangeCount)).toBe(1);
  await page.keyboard.type("!");
  await expect(text).toContainText("Mara! found the brass key.");
  // CodeMirror's own Go to line, on the same keys, stays shut.
  await expect(page.locator(".cm-panel")).toHaveCount(0);
});

test("goes back to where a chapter was left, and lists the last places", async ({ page, request }) => {
  const novel = await fullNovel(request);
  const text = await openChapter(page, novel);
  await text.click();
  await page.keyboard.press("Control+End");
  await go(page, "storm", "The storm Chapter 2");
  await expect(text).toContainText("Rain fell on the quay.");
  await go(page, "ferry", "The ferry Scene · 1. The harbour");
  await expect(card(page)).toContainText("The ferry");
  await go(page, "harbour", "The harbour Chapter 1");
  await expect(text).toBeFocused();
  await page.keyboard.type(" Still.");
  await expect(text).toContainText("The harbour was dark. Still.");

  // Newest first, without the chapter that's open. Enter goes to the newest.
  await press(page);
  await expect(results(page)).toHaveText(["The ferry Scene · 1. The harbour", "The storm Chapter 2"]);
  await page.keyboard.press("Enter");
  await expect(card(page)).toContainText("The ferry");
});

test("offers to search the book when no name matches", async ({ page, request }) => {
  const novel = await fullNovel(request);
  const text = await openChapter(page, novel);
  await text.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" A lantern swung.");
  await go(page, "lantern swung", "Search the book for “lantern swung”");
  const panel = page.getByRole("region", { name: "Search and replace across the whole book" });
  await expect(panel.getByLabel("Find a word or phrase")).toHaveValue("lantern swung");
  await expect(panel.locator(".search-status").first()).toHaveText("1 match.");
});

test("asks before dropping an unsaved scene card, and staying moves nothing", async ({ page, request }) => {
  await openChapter(page, await fullNovel(request));
  await go(page, "ferry", "The ferry Scene · 1. The harbour");
  await card(page).getByRole("button", { name: "Edit", exact: true }).click();
  const summary = page.getByLabel("Summary");
  await summary.fill("Mara leaves.");

  for (const [typed, first] of [["storm", "The storm Chapter 2"], ["quay", "On the quay Scene · 2. The storm"], ["debt", "The debt Thread"], ["nowhere", "Search the book for “nowhere”"]]) {
    const asked: string[] = [];
    page.once("dialog", (d) => { asked.push(d.message()); void d.dismiss(); });
    await go(page, typed, first);
    expect(asked).toEqual(["Leave without saving? Your changes to the scene card “The ferry” will be lost."]);
    await expect(summary).toHaveValue("Mara leaves.");
  }
  page.once("dialog", (d) => void d.accept());
  await go(page, "quay", "On the quay Scene · 2. The storm");
  await expect(card(page)).toContainText("On the quay");
  await expect(summary).toHaveCount(0);
});

test("works offline with what this device has", async ({ page, context, request }) => {
  const novel = await fullNovel(request);
  await openChapter(page, novel);
  // Opening the box once keeps the cards and threads here.
  await go(page, "debt", "The debt Thread");
  await expect(thread(page)).toContainText("The debt");
  await context.setOffline(true);
  await go(page, "quay", "On the quay Scene · 2. The storm");
  await expect(card(page)).toContainText("On the quay");
  await go(page, "zoe", "Zoë Hale Character");
  await expect(page.getByRole("region", { name: "Story Guide" }).locator(".bible-item.is-selected")).toContainText("Zoë Hale");
  await go(page, "harbour", "The harbour Chapter 1");
  await expect(page.locator(".cm-content")).toContainText("Mara found the brass key.");
  await context.setOffline(false);
});

test("says so offline when the cards and threads aren't on this device", async ({ page, context, request }) => {
  await openChapter(page, await fullNovel(request));
  await context.setOffline(true);
  await press(page);
  await expect(box(page).getByRole("status")).toContainText("Scene cards and threads aren't all on this device.");
  await page.keyboard.type("storm");
  await expect(results(page)).toHaveText(["The storm Chapter 2"]);
  await context.setOffline(false);
});

test("is first in Tools, and stays shut over another dialog", async ({ page, request }) => {
  await openChapter(page, await fullNovel(request));
  const tools = page.locator(".desk-more", { has: page.locator(".tools-menu") });
  await tools.locator("summary").click();
  const item = tools.locator(".tools-menu button").first();
  await expect(item).toHaveText("Go to…Ctrl+Alt+G");
  await item.click();
  await expect(field(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(tools.locator("summary")).toBeFocused();

  await tools.locator("summary").click();
  await tools.getByRole("button", { name: "Markdown shortcuts" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await press(page);
  await expect(box(page)).toHaveCount(0);
});

test("keeps Focus mode for a chapter and leaves it for anything else", async ({ page, request }) => {
  const text = await openChapter(page, await fullNovel(request));
  await page.keyboard.press("Control+Alt+f");
  const focused = page.locator(".workspace.focus-mode");
  await expect(focused).toHaveCount(1);
  await press(page);
  await page.keyboard.press("Escape");
  await expect(box(page)).toHaveCount(0);
  await expect(focused).toHaveCount(1);
  await go(page, "storm", "The storm Chapter 2");
  await expect(text).toContainText("Rain fell on the quay.");
  await expect(focused).toHaveCount(1);
  await go(page, "ferry", "The ferry Scene · 1. The harbour");
  await expect(card(page)).toContainText("The ferry");
  await expect(focused).toHaveCount(0);
});

/** A series of two novels and an archived one, with a novel outside it. */
async function fullShelf(page: Page, request: APIRequestContext) {
  const stamp = unique();
  const novel = async (title: string) => (await send(request, "post", "projects", { title: `${title} ${stamp}` })).id as string;
  const [high, low, wrack, loose] = [await novel("High tide"), await novel("Low tide"), await novel("Tidewrack"), await novel("The ferryman")];
  const title = `Tidewater ${stamp}`;
  const series = (await send(request, "post", "series", { title })).find((s: { title: string }) => s.title === title).id as string;
  for (const id of [high, low, wrack]) await send(request, "put", `projects/${id}/series`, { series_id: series });
  await send(request, "patch", `projects/${wrack}`, { archived: true });
  await showOnly(page, { projects: [high, low, wrack, loose], series: [series] });
  return { stamp, high, low, loose, series };
}

const shelfButton = (page: Page) => page.getByRole("button", { name: "Go to…" });

/** Back to the shelf without loading the page again, as offline it couldn't. */
async function toShelf(page: Page) {
  await page.evaluate(() => { window.location.hash = "#/"; });
  await expect(shelfButton(page)).toBeVisible();
}

test("finds novels and series' pages from the shelf", async ({ page, request }) => {
  const { stamp, high, loose, series } = await fullShelf(page, request);
  await page.goto("/");
  const button = shelfButton(page);
  await button.click();
  await expect(field(page)).toBeFocused();
  await expect(box(page).getByRole("status")).toHaveText("Type part of a name: a novel, or a series' pages.");
  await page.keyboard.type("tide");
  // The archived novel isn't one of them.
  await expect(results(page)).toHaveText([
    `Tidewater ${stamp}: Story Guide Series`,
    `Tidewater ${stamp}: Search series Series`,
    `Tidewater ${stamp}: Timeline Series`,
    `High tide ${stamp} Novel · Book 1 of Tidewater ${stamp}`,
    `Low tide ${stamp} Novel · Book 2 of Tidewater ${stamp}`,
  ]);
  // There's no book here to search.
  await field(page).fill("nowhere");
  await expect(box(page).getByRole("status")).toHaveText("Nothing has that name.");
  await expect(results(page)).toHaveCount(0);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await expect(button).toBeFocused();

  await go(page, "ferry", `The ferryman ${stamp} Novel`);
  await expect(page).toHaveURL(new RegExp(`#/p/${loose}`));
  await expect(page.locator(".cm-content")).toBeVisible();
  for (const [typed, label, path] of [["guide", "Story Guide", "guide"], ["search", "Search series", "search"], ["timeline", "Timeline", "timeline"]]) {
    await toShelf(page);
    await go(page, `tidewater ${typed}`, `Tidewater ${stamp}: ${label} Series`);
    await expect(page).toHaveURL(new RegExp(`#/series/${series}/${path}`));
    await expect(page.getByRole("navigation", { name: "This series" }).getByRole("link", { name: label })).toHaveAttribute("aria-current", "page");
  }
  await toShelf(page);
  await go(page, "high", `High tide ${stamp} Novel · Book 1 of Tidewater ${stamp}`);
  await expect(page).toHaveURL(new RegExp(`#/p/${high}`));

  // The shelf keeps its own last places.
  await toShelf(page);
  await press(page);
  await expect(results(page).first()).toHaveText(`High tide ${stamp} Novel · Book 1 of Tidewater ${stamp}`);
  await expect(results(page)).toHaveCount(5);
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Quick capture" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await press(page);
  await expect(box(page)).toHaveCount(0);
});

test("finds other novels under this one's places, and still asks about unsaved edits", async ({ page, request }) => {
  const novel = await fullNovel(request);
  const { stamp, loose, low } = await fullShelf(page, request);
  await openChapter(page, novel);
  await press(page);
  await page.keyboard.type("ferry");
  await expect(results(page)).toHaveText(["The ferry Scene · 1. The harbour", `The ferryman ${stamp} Novel`]);
  // Series' pages and archived novels aren't found from in here.
  await field(page).fill("tide");
  await expect(results(page)).toHaveText([/^High tide/, /^Low tide/]);
  await field(page).fill("ferry");
  await page.keyboard.press("Enter");
  await card(page).getByRole("button", { name: "Edit", exact: true }).click();
  const summary = page.getByLabel("Summary");
  await summary.fill("Mara leaves.");

  const asked: string[] = [];
  page.once("dialog", (d) => { asked.push(d.message()); void d.dismiss(); });
  await go(page, "ferryman", `The ferryman ${stamp} Novel`);
  await expect.poll(() => asked).toEqual(["Leave without saving? Your changes to the scene card “The ferry” will be lost."]);
  await expect(summary).toHaveValue("Mara leaves.");
  await expect(page).toHaveURL(new RegExp(`#/p/${novel.projectId}`));
  page.once("dialog", (d) => { asked.push(d.message()); void d.accept(); });
  await go(page, "ferryman", `The ferryman ${stamp} Novel`);
  await expect(page).toHaveURL(new RegExp(`#/p/${loose}`));
  await expect(page.locator(".cm-content")).toBeVisible();
  expect(asked).toHaveLength(2);

  // From one novel to another, with the one just left now among the others.
  await go(page, "low", `Low tide ${stamp} Novel · Book 2 of Tidewater ${stamp}`);
  await expect(page).toHaveURL(new RegExp(`#/p/${low}`));
  await expect(page.locator(".cm-content")).toBeVisible();
  await press(page);
  await page.keyboard.type("tide");
  await expect(results(page)).toHaveText([/^High tide/]);
});

test("finds novels offline, on the shelf and in a novel", async ({ page, context, request }) => {
  const { stamp, high, low } = await fullShelf(page, request);
  await page.goto("/");
  await expect(shelfButton(page)).toBeVisible();
  await go(page, "high", `High tide ${stamp} Novel · Book 1 of Tidewater ${stamp}`);
  await expect(page.locator(".cm-content")).toBeVisible();
  await toShelf(page);
  await go(page, "low", `Low tide ${stamp} Novel · Book 2 of Tidewater ${stamp}`);
  await expect(page.locator(".cm-content")).toBeVisible();
  // The stand-ins for the lists would answer even offline.
  await page.unrouteAll();
  await context.setOffline(true);
  await go(page, "high", `High tide ${stamp} Novel · Book 1 of Tidewater ${stamp}`);
  await expect(page).toHaveURL(new RegExp(`#/p/${high}`));
  await expect(page.locator(".cm-content")).toBeVisible();
  await toShelf(page);
  await expect(page.getByText("You're offline.")).toBeVisible();
  await go(page, "low", `Low tide ${stamp} Novel · Book 2 of Tidewater ${stamp}`);
  await expect(page).toHaveURL(new RegExp(`#/p/${low}`));
  await toShelf(page);
  await press(page);
  await field(page).fill("tidewater");
  await expect(results(page)).toHaveCount(3);
  await expect(results(page).first()).toHaveText(`Tidewater ${stamp}: Story Guide Series`);
  await context.setOffline(false);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("opens from More and goes where it's tapped", async ({ page, request }) => {
    const text = await openChapter(page, await fullNovel(request));
    const more = page.locator(".desk-more:not(.view-menu)");
    await more.locator("summary").tap();
    await expect(more.getByRole("button", { name: "Go to…" })).toHaveCount(1);
    await more.getByRole("button", { name: "Go to…" }).tap();
    await field(page).fill("the");
    await expect(results(page)).toHaveCount(6);
    const bounds = (await box(page).boundingBox())!;
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
    for (const row of await results(page).all()) expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await results(page).filter({ hasText: "The storm" }).first().tap();
    await expect(text).toContainText("Rain fell on the quay.");
    await expect(text).toHaveAttribute("aria-readonly", "true");

    await press(page);
    await box(page).getByRole("button", { name: "Close" }).tap();
    await expect(box(page)).toHaveCount(0);
  });

  test("opens from the shelf's own button", async ({ page, request }) => {
    const { stamp, loose } = await fullShelf(page, request);
    await page.goto("/");
    const button = shelfButton(page);
    expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await button.tap();
    await field(page).fill("ferry");
    await results(page).filter({ hasText: `The ferryman ${stamp}` }).tap();
    await expect(page).toHaveURL(new RegExp(`#/p/${loose}`));
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });
});

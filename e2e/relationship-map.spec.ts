// The Story Guide's map: everyone, and one entry's circle (docs/design/relationship-map.md).
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, newChapter, openChapter, unique } from "./lantern";

test.use({ viewport: { width: 1440, height: 900 } });

type Kind = "character" | "place" | "thing" | "note";
async function made(request: APIRequestContext, path: string, data: object): Promise<string> {
  const res = await request.post(`${API}${path}`, { data });
  expect(res.ok(), await res.text()).toBe(true);
  return (await res.json()).id;
}
const relate = (request: APIRequestContext, projectId: string, from: string, to: string, label: string, backLabel = "", chapters: object = {}) =>
  made(request, `/api/projects/${projectId}/relationships`, { from, to, label, backLabel, ...chapters });

/** Mara is joined to Tom Hale twice and to Mill House. Tom owns The Lamp. Ada is joined to nobody. */
async function novel(request: APIRequestContext) {
  const chapter = await newChapter(request, "[[Mara]] saw [[Tom Hale]].");
  const add = (name: string, kind: Kind) => made(request, `/api/projects/${chapter.projectId}/bible`, { name, kind });
  const ada = await add("Ada", "character");
  const mara = await add("Mara", "character");
  const tom = await add("Tom Hale", "character");
  const house = await add("Mill House", "place");
  const lamp = await add("The Lamp", "thing");
  await relate(request, chapter.projectId, mara, tom, "sister of", "brother of");
  await relate(request, chapter.projectId, mara, tom, "owes money to");
  await relate(request, chapter.projectId, mara, house, "lives at");
  await relate(request, chapter.projectId, tom, lamp, "owner of");
  return { ...chapter, ada, mara, tom, house, lamp };
}

/** Three chapters. Mara works for Tom Hale until the second, lives at Mill House from it, and is married to him from the third. */
async function changingNovel(request: APIRequestContext) {
  const chapter = await newChapter(request, "Mara arrived.");
  const project = `/api/projects/${chapter.projectId}`;
  await request.patch(`${API}/api/chapters/${chapter.chapterId}`, { data: { title: "Arrival" } });
  const dismissed = await made(request, `${project}/chapters`, { title: "Dismissed" });
  const wedding = await made(request, `${project}/chapters`, { title: "The wedding" });
  const mara = await made(request, `${project}/bible`, { name: "Mara", kind: "character" });
  const tom = await made(request, `${project}/bible`, { name: "Tom Hale", kind: "character" });
  const house = await made(request, `${project}/bible`, { name: "Mill House", kind: "place" });
  const lamp = await made(request, `${project}/bible`, { name: "The Lamp", kind: "thing" });
  await relate(request, chapter.projectId, mara, tom, "works for", "", { untilChapterId: dismissed });
  await relate(request, chapter.projectId, mara, house, "lives at", "", { fromChapterId: dismissed });
  await relate(request, chapter.projectId, mara, tom, "married to", "", { fromChapterId: wedding });
  await relate(request, chapter.projectId, tom, lamp, "owner of");
  return { ...chapter, dismissed, wedding };
}

const guide = (page: Page) => page.getByRole("region", { name: /^(Series )?Story Guide$/ });
const show = (page: Page, as: "List" | "Map") => guide(page).getByRole("group", { name: "Show the guide as" }).getByRole("button", { name: as, exact: true });
const picture = (page: Page, name: string) => guide(page).getByRole("group", { name: `Map of ${name}`, exact: true });
const names = (page: Page) => guide(page).locator(".map-name");
const labels = (page: Page) => guide(page).locator(".map-label");
const lines = (page: Page) => guide(page).locator(".map-lines .relationship-text");
const choose = (page: Page, name: string) => guide(page).locator(".bible-list .bible-item", { hasText: name }).click();
async function openGuide(page: Page) {
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: "Story Guide", exact: true }).click();
}
/** The map as it opens, on everyone. */
async function openMap(page: Page) {
  await show(page, "Map").click();
  await expect(picture(page, "everyone")).toBeVisible();
}
const atList = (page: Page) => guide(page).getByLabel("At", { exact: true });
const change = (page: Page) => guide(page).getByRole("status");
const inPicture = (page: Page, name: string) => names(page).filter({ hasText: name });
/** Where a name is drawn, and how large the map is. */
const drawnAt = async (page: Page, name: string) => (await names(page).filter({ hasText: name }).boundingBox())!;
const scale = async (page: Page) => Number(/scale\((.+)\)/.exec((await guide(page).locator(".map-picture > g").getAttribute("transform"))!)![1]);

test("opens an entry's circle from its card, goes to another and back to the list", async ({ page, request }) => {
  const book = await novel(request);
  await openChapter(page, book);
  await openGuide(page);
  await choose(page, "Ada");
  await expect(guide(page).getByRole("button", { name: "Add a relationship" })).toBeVisible();
  await expect(guide(page).getByRole("button", { name: "See on the map" })).toHaveCount(0);

  await choose(page, "Mill House");
  await guide(page).getByRole("button", { name: "See on the map" }).click();
  await expect(picture(page, "Mill House")).toBeVisible();
  await expect(names(page)).toHaveCount(2);
  // As its own card says it, cut to 24 characters.
  await expect(labels(page).locator("text")).toHaveText(["Mara: lives at Mill", "Hou…"]);
  await expect(lines(page)).toHaveText(["Mara: lives at Mill House"]);

  await picture(page, "Mill House").getByRole("button", { name: "Mara, character" }).click();
  await expect(picture(page, "Mara")).toBeVisible();
  await expect(names(page)).toHaveCount(3);
  await expect(labels(page).locator("text")).toHaveText(["sister of +1", "lives at"]);
  await expect(lines(page)).toHaveText(["sister of Tom Hale", "owes money to Tom Hale", "lives at Mill House"]);

  // Two steps adds what those are joined to, on the map and below it.
  await guide(page).getByLabel("Two steps").check();
  await expect(names(page)).toHaveCount(4);
  await expect(labels(page).locator("text")).toHaveText(["sister of +1", "lives at", "owner of"]);
  await expect(lines(page).last()).toHaveText("owner of The Lamp");

  // The lines below go from entry to entry too.
  await guide(page).locator(".map-lines").getByRole("button", { name: "The Lamp" }).click();
  await expect(picture(page, "The Lamp")).toBeVisible();

  // The switch keeps its place for the visit, and a reload.
  await show(page, "List").click();
  await expect(guide(page).getByLabel("Name", { exact: true })).toHaveValue("Mill House");
  await show(page, "Map").click();
  await expect(picture(page, "The Lamp")).toBeVisible();
  await page.reload();
  await expect(picture(page, "The Lamp")).toBeVisible();
  await expect(guide(page).getByLabel("Two steps")).toBeChecked();

  await guide(page).getByRole("button", { name: "Open entry" }).click();
  await expect(guide(page).getByLabel("Name", { exact: true })).toHaveValue("The Lamp");
  await expect(show(page, "List")).toHaveAttribute("aria-pressed", "true");
});

test("opens on everyone, goes to one entry and back, and says when nobody is joined", async ({ page, request }) => {
  const book = await novel(request);
  await openChapter(page, book);
  await openGuide(page);
  await openMap(page);
  await expect(names(page)).toHaveCount(4);
  await expect(guide(page).locator(".map-line")).toHaveCount(3);
  await expect(labels(page)).toHaveCount(0);
  await expect(guide(page).getByRole("button", { name: "Open entry" })).toHaveCount(0);
  await expect(guide(page).getByLabel("Two steps")).toHaveCount(0);
  const everyone = guide(page).getByRole("button", { name: "Everyone", exact: true });
  await expect(everyone).toHaveAttribute("aria-pressed", "true");
  await expect(guide(page).getByLabel("Entry", { exact: true }).locator("option")).toHaveText(["Choose an entry…", "Mara", "Tom Hale", "Mill House", "The Lamp"]);

  // Below, each joined entry with its lines, as its own card says them, then those joined to nobody.
  const below = guide(page).getByRole("region", { name: "Everyone's relationships" });
  await expect(below.getByRole("heading", { level: 4 })).toHaveText(["Mara", "Tom Hale", "Mill House", "The Lamp", "Not joined to anyone (1)"]);
  await expect(lines(page)).toHaveText([
    "sister of Tom Hale", "owes money to Tom Hale", "lives at Mill House",
    "brother of Mara", "Mara: owes money to Tom Hale", "owner of The Lamp",
    "Mara: lives at Mill House", "Tom Hale: owner of The Lamp",
  ]);

  const before = await drawnAt(page, "Tom Hale");
  await inPicture(page, "Tom Hale").click();
  await expect(picture(page, "Tom Hale")).toBeVisible();
  await expect(everyone).toHaveAttribute("aria-pressed", "false");
  await everyone.click();
  await expect(picture(page, "everyone")).toBeVisible();
  // The same guide gives the same picture.
  await expect.poll(() => drawnAt(page, "Tom Hale")).toEqual(before);

  await below.getByRole("button", { name: "Ada" }).click();
  await expect(guide(page).getByLabel("Name", { exact: true })).toHaveValue("Ada");
  await expect(guide(page).locator(".bible-detail")).toBeFocused();

  await openChapter(page, await newChapter(request, "Nobody yet."));
  await openGuide(page);
  await show(page, "Map").click();
  await expect(guide(page).getByText("Nobody is joined yet. Open an entry and choose Add a relationship.")).toBeVisible();
});

test("leaves out kinds of entry without moving the rest, and keeps that for the visit", async ({ page, request }) => {
  const book = await novel(request);
  await openChapter(page, book);
  await openGuide(page);
  await openMap(page);
  const kinds = guide(page).getByRole("group", { name: "Kinds to show" });
  const before = await drawnAt(page, "Mara");
  await kinds.getByLabel("Things").uncheck();
  await expect(names(page)).toHaveCount(3);
  await expect(guide(page).locator(".map-line")).toHaveCount(2);
  await expect(lines(page).filter({ hasText: "The Lamp" })).toHaveCount(0);
  expect(await drawnAt(page, "Mara")).toEqual(before);
  await kinds.getByLabel("Characters").uncheck();
  await expect(names(page)).toHaveCount(1);
  await expect(guide(page).getByRole("heading", { name: "Only joined to kinds you've left out (1)" })).toBeVisible();
  await expect(guide(page).getByRole("heading", { name: /Not joined/ })).toHaveCount(0);

  // An entry that was chosen stays in the middle, whatever its kind.
  await guide(page).getByLabel("Entry", { exact: true }).selectOption({ label: "Mara" });
  await expect(names(page)).toHaveText([/Mara/, /Mill House/]);
  await expect(lines(page)).toHaveText(["lives at Mill House"]);
  await page.reload();
  await expect(names(page)).toHaveText([/Mara/, /Mill House/]);
  await kinds.getByLabel("Places").uncheck();
  await expect(guide(page).getByText("Everyone Mara is joined to is of a kind you've left out.")).toBeVisible();
  await guide(page).getByRole("button", { name: "Everyone", exact: true }).click();
  await expect(guide(page).getByText("Nobody of the kinds you've ticked is joined.")).toBeVisible();
  await kinds.getByLabel("Characters").check();
  await expect(names(page)).toHaveCount(2);
});

test("goes from everyone to one entry by keyboard", async ({ page, request }) => {
  const book = await novel(request);
  await openChapter(page, book);
  await openGuide(page);
  await openMap(page);
  const button = (of: string, name: string) => picture(page, of).getByRole("button", { name });
  await button("everyone", "Mara, character").focus();
  await page.keyboard.press("Tab");
  await expect(button("everyone", "Tom Hale, character")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(button("Tom Hale", "Tom Hale, character")).toBeFocused();
  const everyone = guide(page).getByRole("button", { name: "Everyone", exact: true });
  await everyone.focus();
  await page.keyboard.press("Enter");
  await expect(picture(page, "everyone")).toBeVisible();
  await expect(everyone).toBeFocused();
});

test("steps through the book by keyboard, with everyone staying where they are", async ({ page, request }) => {
  const book = await changingNovel(request);
  await openChapter(page, book);
  await openGuide(page);
  await openMap(page);
  // It opens on the whole book, with what doesn't hold all through it dashed, and the chapters in words below.
  await expect(atList(page).locator("option:checked")).toHaveText("The whole book");
  await expect(atList(page).locator("option")).toHaveText(["The whole book", "1. Arrival", "2. Dismissed", "3. The wedding"]);
  await expect(guide(page).locator(".map-line")).toHaveCount(3);
  await expect(guide(page).locator(".map-line.is-part")).toHaveCount(2);
  await expect(change(page)).toHaveText("");
  await expect(lines(page).first()).toHaveText("works for Tom Hale, until chapter 2, Dismissed");
  const everyone = ["Mara", "Tom Hale", "Mill House", "The Lamp"];
  const places = () => Promise.all(everyone.map((name) => drawnAt(page, name)));
  const before = await places();

  await atList(page).focus();
  await page.keyboard.press("ArrowDown");
  await expect(atList(page).locator("option:checked")).toHaveText("1. Arrival");
  await expect(change(page)).toHaveText("2 of 4 relationships hold here.");
  await expect(guide(page).locator(".map-line")).toHaveCount(2);
  await expect(guide(page).locator(".map-line.is-part")).toHaveCount(0);
  await expect(names(page)).toHaveCount(4);
  await expect(guide(page).locator(".map-name.is-apart")).toHaveText([/Mill House/]);
  await expect(picture(page, "everyone").getByRole("button", { name: "Mill House, place, not joined in this chapter" })).toBeVisible();
  await expect(guide(page).getByRole("heading", { name: "Not joined to anyone in this chapter (1)" })).toBeVisible();
  expect(await places()).toEqual(before);

  await page.keyboard.press("ArrowDown");
  await expect(change(page)).toHaveText("1 more than in chapter 1.");
  await expect(guide(page).locator(".map-name.is-apart")).toHaveCount(0);
  expect(await places()).toEqual(before);
  await page.keyboard.press("ArrowDown");
  await expect(change(page)).toHaveText("1 more than in chapter 2, 1 fewer.");
  await expect(lines(page).filter({ hasText: "works for" })).toHaveCount(0);
  expect(await places()).toEqual(before);
  // It stops at the last chapter, and goes back the same way.
  await page.keyboard.press("ArrowDown");
  await expect(atList(page).locator("option:checked")).toHaveText("3. The wedding");
  await page.keyboard.press("ArrowUp");
  await expect(change(page)).toHaveText("1 more than in chapter 3, 1 fewer.");
  await expect(atList(page)).toBeFocused();

  // The choice lasts for the visit, and ends with its chapter.
  await page.reload();
  await expect(atList(page).locator("option:checked")).toHaveText("2. Dismissed");
  await expect(guide(page).locator(".map-line")).toHaveCount(3);
  await request.delete(`${API}/api/chapters/${book.dismissed}`);
  await page.reload();
  await expect(atList(page).locator("option:checked")).toHaveText("The whole book");
});

test("draws one entry's circle again for each chapter", async ({ page, request }) => {
  const book = await changingNovel(request);
  await openChapter(page, book);
  await openGuide(page);
  await openMap(page);
  await guide(page).getByLabel("Entry", { exact: true }).selectOption({ label: "Mill House" });
  await expect(names(page)).toHaveCount(2);
  await expect(guide(page).locator(".map-line.is-part")).toHaveCount(1);
  await atList(page).selectOption({ label: "1. Arrival" });
  await expect(names(page)).toHaveText([/Mill House/]);
  await expect(change(page)).toHaveText("0 of 1 relationship holds here.");
  await expect(guide(page).getByText("Mill House isn't joined to anyone in chapter 1, Arrival.")).toBeVisible();

  await guide(page).getByLabel("Entry", { exact: true }).selectOption({ label: "Mara" });
  await expect(names(page)).toHaveText([/Mara/, /Tom Hale/]);
  await expect(labels(page).locator("text")).toHaveText(["works for"]);
  await atList(page).selectOption({ label: "3. The wedding" });
  await expect(names(page)).toHaveText([/Mara/, /Tom Hale/, /Mill House/]);
  await expect(labels(page).locator("text")).toHaveText(["married to", "lives at"]);
  await expect(change(page)).toHaveText("2 more than in chapter 1, 1 fewer.");
  await expect(lines(page)).toHaveText(["lives at Mill House, from chapter 2, Dismissed", "married to Tom Hale, from chapter 3, The wedding"]);
});

test("asks before the map drops a relationship being written, and links still open entries in the list", async ({ page, request }) => {
  const book = await novel(request);
  await openChapter(page, book);
  await openGuide(page);
  await choose(page, "Mara");
  await guide(page).getByRole("button", { name: "Add a relationship" }).click();
  await guide(page).getByLabel("How Mara is related").fill("afraid of");
  let answer = false;
  let asked = 0;
  page.on("dialog", (dialog) => { asked++; void (answer ? dialog.accept() : dialog.dismiss()); });
  await show(page, "Map").click();
  await guide(page).getByRole("button", { name: "See on the map" }).click();
  expect(asked).toBe(2);
  await expect(guide(page).getByLabel("How Mara is related")).toHaveValue("afraid of");
  answer = true;
  await openMap(page);

  await page.getByRole("button", { name: /Back to/ }).click();
  await page.locator(".page .cm-content").getByText("Tom Hale", { exact: true }).click();
  await page.locator("aside.peek").getByRole("button", { name: /Story Guide|Edit|Open/ }).first().click();
  await expect(guide(page).getByLabel("Name", { exact: true })).toHaveValue("Tom Hale");
});

test("works by keyboard, in the list's order", async ({ page, request }) => {
  const book = await novel(request);
  await openChapter(page, book);
  await openGuide(page);
  await choose(page, "Mara");
  await guide(page).getByRole("button", { name: "See on the map" }).focus();
  await page.keyboard.press("Enter");
  const button = (centre: string, name: string) => picture(page, centre).getByRole("button", { name });
  await expect(button("Mara", "Mara, character")).toBeFocused();
  await expect(button("Mara", "Mara, character")).toHaveAttribute("aria-current", "true");
  await page.keyboard.press("Tab");
  await expect(button("Mara", "Tom Hale, character")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(button("Mara", "Mill House, place")).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Enter");
  await expect(button("Tom Hale", "Tom Hale, character")).toBeFocused();
  await expect(names(page)).toHaveCount(3);

  // Focusing a name that's out of sight brings it into view.
  for (let i = 0; i < 6; i++) await guide(page).getByRole("button", { name: "Larger" }).click();
  const frame = (await picture(page, "Tom Hale").boundingBox())!;
  await button("Tom Hale", "Tom Hale, character").focus();
  for (const name of ["The Lamp", "Tom Hale", "Mara"]) {
    await page.keyboard.press(name === "The Lamp" ? "Tab" : "Shift+Tab");
    // The map is drawn a moment after the key.
    await expect(async () => {
      const at = await drawnAt(page, name);
      expect(at.x).toBeGreaterThanOrEqual(frame.x);
      expect(at.y).toBeGreaterThanOrEqual(frame.y);
      expect(at.x + at.width).toBeLessThanOrEqual(frame.x + frame.width);
      expect(at.y + at.height).toBeLessThanOrEqual(frame.y + frame.height);
    }).toPass({ timeout: 5000 });
  }

  await guide(page).getByRole("button", { name: "Open entry" }).focus();
  await page.keyboard.press("Enter");
  await expect(guide(page).locator(".bible-detail")).toBeFocused();
});

test("moves by dragging, and changes size with the buttons and Ctrl with the wheel but not the wheel alone", async ({ page, request }) => {
  const book = await novel(request);
  await openChapter(page, book);
  await openGuide(page);
  await openMap(page);
  await inPicture(page, "Mara").click();
  await expect(picture(page, "Mara")).toBeVisible();
  const start = await drawnAt(page, "Tom Hale");
  // A drag that starts on a name moves the picture and doesn't choose the name.
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(start.x + start.width / 2 + 60, start.y + start.height / 2 + 40, { steps: 4 });
  await page.mouse.up();
  // The map is drawn a moment after the pointer moves.
  await expect.poll(async () => {
    const at = await drawnAt(page, "Tom Hale");
    return [Math.round(at.x - start.x), Math.round(at.y - start.y)];
  }).toEqual([60, 40]);
  const dragged = await drawnAt(page, "Tom Hale");
  await expect(picture(page, "Mara")).toBeVisible();

  const fit = await scale(page);
  await guide(page).getByRole("button", { name: "Larger" }).click();
  await expect.poll(() => scale(page)).toBeCloseTo(fit * 1.25);
  await guide(page).getByRole("button", { name: "Smaller" }).click();
  await expect.poll(() => scale(page)).toBeCloseTo(fit);
  await page.mouse.move(dragged.x, dragged.y);
  await page.mouse.wheel(0, 40);
  expect(await scale(page)).toBeCloseTo(fit);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -40);
  await page.keyboard.up("Control");
  await expect.poll(() => scale(page)).toBeGreaterThan(fit);
  await guide(page).getByRole("button", { name: "Fit" }).click();
  await expect.poll(async () => (await drawnAt(page, "Tom Hale")).x).toBeCloseTo(start.x);

  // Straight after a drag, a click still chooses.
  await names(page).filter({ hasText: "Tom Hale" }).click();
  await expect(picture(page, "Tom Hale")).toBeVisible();
});

test("includes the series' entries, marked in words", async ({ page, request }) => {
  const book = await novel(request);
  const title = `Saga ${unique()}`;
  const list: { id: string; title: string }[] = await (await request.post(`${API}/api/series`, { data: { title } })).json();
  const seriesId = list.find((s) => s.title === title)!.id;
  expect((await request.put(`${API}/api/projects/${book.projectId}/series`, { data: { series_id: seriesId } })).ok()).toBe(true);
  const sea = await made(request, `/api/series/${seriesId}/entries`, { name: "The Sea", kind: "place" });
  const crown = await made(request, `/api/series/${seriesId}/entries`, { name: "The Crown", kind: "thing" });
  await made(request, `/api/series/${seriesId}/relationships`, { from: sea, to: crown, label: "hides", backLabel: "" });
  await relate(request, book.projectId, book.mara, sea, "afraid of");
  await openChapter(page, book);
  await openGuide(page);
  await choose(page, "The Sea");
  await guide(page).getByRole("button", { name: "See on the map" }).click();
  await expect(picture(page, "The Sea").getByRole("button")).toHaveCount(3);
  await expect(picture(page, "The Sea").getByRole("button", { name: "The Crown, thing, series" })).toBeVisible();
  await expect(lines(page)).toHaveText(["Mara: afraid of The Sea", "hides The Crown series"]);
  await guide(page).getByRole("button", { name: "Everyone", exact: true }).click();
  await expect(names(page)).toHaveCount(6);
  await expect(guide(page).locator(".map-name.is-series")).toHaveCount(2);

  // The series' own guide has the same map, of its own entries, which aren't marked there.
  await page.goto(`/#/series/${seriesId}/guide`);
  await guide(page).locator(".bible-item", { hasText: "The Crown" }).click();
  await guide(page).getByRole("button", { name: "See on the map" }).click();
  await expect(picture(page, "The Crown").getByRole("button", { name: "The Crown, thing", exact: true })).toBeFocused();
  await expect(lines(page)).toHaveText(["The Sea: hides The Crown"]);
  await guide(page).getByRole("button", { name: "Everyone", exact: true }).click();
  await expect(names(page)).toHaveCount(2);
  await expect(guide(page).locator(".map-name.is-series")).toHaveCount(0);
  await expect(guide(page).getByText("Mara")).toHaveCount(0);
  // Its relationships always hold.
  await expect(atList(page)).toHaveCount(0);
  await page.reload();
  await inPicture(page, "The Sea").click();
  await guide(page).getByRole("button", { name: "Open entry" }).click();
  await expect(guide(page).getByLabel("Name", { exact: true })).toHaveValue("The Sea");
  await expect(guide(page).locator(".bible-detail")).toBeFocused();
});

test("opens offline from this device", async ({ page, request }) => {
  const book = await novel(request);
  await openChapter(page, book);
  await openGuide(page);
  await openMap(page);
  // Nothing but this device's copy: everything the page asks Lantern for fails.
  await page.route("**/api/**", (route) => route.abort());
  await page.reload();
  await expect(picture(page, "everyone")).toBeVisible();
  await expect(lines(page)).toHaveCount(8);
  await picture(page, "everyone").getByRole("button", { name: "Tom Hale, character" }).click();
  await expect(picture(page, "Tom Hale")).toBeVisible();
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test("shows one entry's circle, chosen from a list, inside the screen", async ({ page, request }) => {
    const book = await novel(request);
    await openChapter(page, book);
    await page.evaluate((id) => sessionStorage.setItem(`lantern:view:${id}`, "bible"), book.projectId);
    await page.reload();
    await show(page, "Map").tap();
    // Everyone is only its lines here.
    await expect(guide(page).getByRole("region", { name: "Everyone's relationships" })).toBeVisible();
    await expect(lines(page)).toHaveCount(8);
    await expect(guide(page).locator(".map-picture")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await guide(page).getByLabel("Entry", { exact: true }).selectOption({ label: "Tom Hale" });
    await expect(picture(page, "Tom Hale")).toBeVisible();
    await expect(names(page)).toHaveCount(3);
    for (const name of ["Mara", "Tom Hale", "The Lamp"]) {
      const at = await drawnAt(page, name);
      expect(at.x).toBeGreaterThanOrEqual(0);
      expect(at.x + at.width).toBeLessThanOrEqual(390);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await names(page).filter({ hasText: "The Lamp" }).tap();
    await expect(picture(page, "The Lamp")).toBeVisible();
    await guide(page).getByRole("button", { name: "Open entry" }).tap();
    await expect(guide(page).getByLabel("Name", { exact: true })).toHaveValue("The Lamp");
  });

  test("shows a chapter's relationships, inside the screen", async ({ page, request }) => {
    const book = await changingNovel(request);
    await openChapter(page, book);
    await page.evaluate((id) => sessionStorage.setItem(`lantern:view:${id}`, "bible"), book.projectId);
    await page.reload();
    await show(page, "Map").tap();
    await expect(lines(page)).toHaveCount(8);
    await atList(page).selectOption({ label: "1. Arrival" });
    await expect(lines(page)).toHaveCount(4);
    await expect(change(page)).toHaveText("2 of 4 relationships hold here.");
    await guide(page).getByLabel("Entry", { exact: true }).selectOption({ label: "Mara" });
    await expect(names(page)).toHaveCount(2);
    await atList(page).selectOption({ label: "3. The wedding" });
    await expect(names(page)).toHaveCount(3);
    await expect(change(page)).toHaveText("2 more than in chapter 1, 1 fewer.");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });
});

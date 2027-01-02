// Search series and the series timeline against the real Worker: novel boundaries, deleted
// chapters, archived and deleted novels, opening a result (on the right copy of a repeated line),
// ties, unknown times and empty series.
import { expect, test, type APIRequestContext } from "@playwright/test";
import { API, newChapter, unique, type Chapter } from "./lantern";

interface SeriesRef { id: string; title: string }

async function newSeries(request: APIRequestContext, title: string): Promise<SeriesRef> {
  const list = (await (await request.post(`${API}/api/series`, { data: { title } })).json()) as SeriesRef[];
  return list.find((s) => s.title === title)!;
}

async function join(request: APIRequestContext, projectId: string, seriesId: string) {
  expect((await request.put(`${API}/api/projects/${projectId}/series`, { data: { series_id: seriesId } })).ok()).toBe(true);
}

async function novel(request: APIRequestContext, title: string, text: string, seriesId: string): Promise<Chapter> {
  const chapter = await newChapter(request, text);
  expect((await request.patch(`${API}/api/projects/${chapter.projectId}`, { data: { title } })).ok()).toBe(true);
  await join(request, chapter.projectId, seriesId);
  return chapter;
}

async function addChapter(request: APIRequestContext, projectId: string, text: string): Promise<string> {
  const res = await request.post(`${API}/api/projects/${projectId}/chapters`, { data: { title: "Later" } });
  expect(res.ok()).toBe(true);
  const { id } = await res.json() as { id: string };
  expect((await request.put(`${API}/api/chapters/${id}`, { data: { content: text, baseVersion: 0 } })).ok()).toBe(true);
  return id;
}

async function card(request: APIRequestContext, chapterId: string, title: string, storyTime: string) {
  const res = await request.post(`${API}/api/chapters/${chapterId}/scenes`);
  expect(res.ok()).toBe(true);
  const { id } = await res.json() as { id: string };
  expect((await request.patch(`${API}/api/scenes/${id}`, { data: { title, story_time: storyTime } })).ok()).toBe(true);
  return id;
}

test("searches a series' saved chapters by novel, leaves out what it should, and opens a match in its novel", async ({ page, request, context }) => {
  const stamp = unique();
  const word = `glimmer${stamp}`;
  const title = `Lamp cycle ${stamp}`;
  const series = await newSeries(request, title);
  const first = await novel(request, `First ${stamp}`, `The ${word} on the quay.`, series.id);
  const deleted = await addChapter(request, first.projectId, `A deleted ${word}.`);
  expect((await request.delete(`${API}/api/chapters/${deleted}`)).ok()).toBe(true);
  await addChapter(request, first.projectId, `Then a second ${word} in chapter two.`);
  const second = await novel(request, `Second ${stamp}`, `Far off, the ${word} came back over the water.`, series.id);
  const archived = await novel(request, `Archived ${stamp}`, `An old ${word}.`, series.id);
  expect((await request.patch(`${API}/api/projects/${archived.projectId}`, { data: { archived: true } })).ok()).toBe(true);
  const gone = await novel(request, `Gone ${stamp}`, `A gone ${word}.`, series.id);
  expect((await request.delete(`${API}/api/projects/${gone.projectId}`)).ok()).toBe(true);
  await newChapter(request, `Not in the series: ${word}.`);

  await page.goto("/");
  await page.getByRole("region", { name: title }).getByRole("link", { name: `Search ${title}` }).click();
  await expect(page.getByRole("heading", { name: `${title}: Search series` })).toBeVisible();
  await page.getByLabel("Find a word or phrase").fill(word);
  await page.getByRole("button", { name: "Search", exact: true }).click();

  await expect(page.locator(".search-status").last()).toHaveText("3 matches in 2 novels. 1 archived novel left out.");
  const book1 = page.getByRole("region", { name: `Book 1: First ${stamp}` });
  const book2 = page.getByRole("region", { name: `Book 2: Second ${stamp}` });
  await expect(book1.locator(".search-result strong")).toHaveText(["Chapter 1: Chapter 1", "Chapter 2: Later"]);
  await expect(book2.locator(".search-result")).toHaveCount(1);
  await expect(page.getByText(`A deleted ${word}`)).toHaveCount(0);
  await expect(page.getByText(`A gone ${word}`)).toHaveCount(0);
  await expect(page.getByText(`Not in the series`)).toHaveCount(0);

  await page.getByLabel("Include archived novels").check();
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.locator(".search-status").last()).toHaveText("4 matches in 3 novels.");
  await expect(page.getByRole("region", { name: `Book 3: Archived ${stamp}` })).toContainText("(archived)");

  // Opening a match goes into that novel, at that chapter, with the passage selected.
  await book2.locator(".search-result").click();
  await expect(page).toHaveURL(new RegExp(`#/p/${second.projectId}/${second.chapterId}$`));
  await expect(page.locator(".cm-content")).toContainText("came back over the water");
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString() ?? "")).toContain(word);

  // Back returns to the same search.
  await page.goBack();
  await expect(page.locator(".search-status").last()).toHaveText("4 matches in 3 novels.");

  // Offline, the search says it needs a connection.
  await context.setOffline(true);
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText("Searching a series needs a connection. Go online and try again.");
  await context.setOffline(false);
});

// docs/design/repeated-passages.md, step 2. Identical lines can't be told apart by the selected
// text, so this reads the next line of writing after the editor line that holds the selection.
test("opening the third of three identical lines in a series selects the third", async ({ page, request }) => {
  const stamp = unique();
  const title = `Refusals ${stamp}`;
  const series = await newSeries(request, title);
  const lines = ['"No."', "She turned away from the window.", '"No."', "He followed her into the hall.", '"No."', "The door shut behind them both."];
  const chapter = await novel(request, `Refusing ${stamp}`, lines.join("\n\n"), series.id);

  await page.goto("/");
  await page.getByRole("region", { name: title }).getByRole("link", { name: `Search ${title}` }).click();
  await page.getByLabel("Find a word or phrase").fill("No.");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.locator(".search-status").last()).toHaveText("3 matches in 1 novel.");

  await page.locator(".search-result").nth(2).click();
  await expect(page).toHaveURL(new RegExp(`#/p/${chapter.projectId}/${chapter.chapterId}$`));
  await expect.poll(() => page.evaluate(() => {
    const node = window.getSelection()?.anchorNode;
    const line = (node instanceof Element ? node : node?.parentElement)?.closest(".cm-line");
    if (!line) return null;
    let next = line.nextElementSibling;
    while (next && !next.textContent?.trim()) next = next.nextElementSibling;
    return { selected: window.getSelection()?.toString() ?? "", line: line.textContent ?? "", next: next?.textContent ?? null };
  })).toEqual({ selected: '"No."', line: '"No."', next: "The door shut behind them both." });

  // Back returns to the same search.
  await page.goBack();
  await expect(page.locator(".search-status").last()).toHaveText("3 matches in 1 novel.");
});

test("an empty series says so in its search and timeline", async ({ page, request }) => {
  const series = await newSeries(request, `Empty ${unique()}`);
  await page.goto(`/#/series/${series.id}/search?q=lamp`);
  await expect(page.getByText("This series has no novels yet. Add one from the shelf.")).toBeVisible();
  await page.getByRole("navigation", { name: "This series" }).getByRole("link", { name: "Timeline" }).click();
  await expect(page.getByRole("heading", { name: `${series.title}: Timeline` })).toBeVisible();
  await expect(page.getByText("This series has no novels yet. Add one from the shelf.")).toBeVisible();
});

test("the series timeline orders cards by story time, keeps day numbers per novel and unknown times apart", async ({ page, request }) => {
  const stamp = unique();
  const title = `Saga ${stamp}`;
  const series = await newSeries(request, title);
  const first = await novel(request, `First ${stamp}`, "One.", series.id);
  const second = await novel(request, `Second ${stamp}`, "Two.", series.id);
  await card(request, first.chapterId, "Mayday one", "1 May 1890");
  await card(request, first.chapterId, "Arrival", "Day 2");
  await card(request, first.chapterId, "Undated", "");
  await card(request, second.chapterId, "Earlier", "1888-06-13 9pm");
  await card(request, second.chapterId, "Mayday two", "May 1, 1890");
  await card(request, second.chapterId, "Return", "Day 1");
  await card(request, second.chapterId, "Someday", "the next morning");
  const deleted = await addChapter(request, first.projectId, "Gone.");
  await card(request, deleted, "In a deleted chapter", "1 May 1880");
  expect((await request.delete(`${API}/api/chapters/${deleted}`)).ok()).toBe(true);

  await page.goto("/");
  await page.getByRole("region", { name: title }).getByRole("link", { name: `Timeline for ${title}` }).click();
  await expect(page.getByRole("heading", { name: `${title}: Timeline` })).toBeVisible();
  await expect(page.getByText("never matched against another novel's")).toBeVisible();

  const dated = page.getByRole("region", { name: "Calendar dates" });
  // A later novel's earlier date comes first; a tie keeps book order.
  await expect(dated.locator("h3")).toHaveText(["Earlier", "Mayday one", "Mayday two"]);
  await expect(dated.locator(".series-event").first()).toContainText("Wednesday 13 June 1888, 21:00");
  await expect(dated.locator(".series-event").first()).toContainText("as written: “1888-06-13 9pm”");
  await expect(dated.locator(".series-event").first()).toContainText(`Book 2 · Second ${stamp} · Chapter 1: Chapter 1 · scene 1`);
  await expect(page.getByRole("region", { name: `Day numbers in First ${stamp}` }).locator("h3")).toHaveText(["Arrival"]);
  await expect(page.getByRole("region", { name: `Day numbers in Second ${stamp}` }).locator("h3")).toHaveText(["Return"]);
  const unknown = page.getByRole("region", { name: "No story time" });
  await expect(unknown.locator("h3")).toHaveText(["Undated", "Someday"]);
  await expect(unknown).toContainText("Lantern can't read “the next morning”");
  await expect(page.getByText("In a deleted chapter")).toHaveCount(0);

  // A card opens in its own novel's Scenes.
  await dated.getByRole("link", { name: "Earlier" }).click();
  await expect(page).toHaveURL(new RegExp(`#/p/${second.projectId}/scenes/`));
});

test("the series timeline says how old the series' characters are, offline too, and flags one not born yet", async ({ page, request, context }) => {
  const stamp = unique();
  const series = await newSeries(request, `Ages ${stamp}`);
  const first = await novel(request, `First ${stamp}`, "One.", series.id);
  const second = await novel(request, `Second ${stamp}`, "Two.", series.id);
  const names = async (id: string, data: Record<string, string>) => expect((await request.patch(`${API}/api/scenes/${id}`, { data })).ok()).toBe(true);
  for (const data of [{ name: "Mara", born: "1862" }, { name: "Tom", born: "14 June 1889" }, { name: "Ash", born: "34 on Day 1" }]) {
    expect((await request.post(`${API}/api/series/${series.id}/entries`, { data: { kind: "character", ...data } })).ok()).toBe(true);
  }
  // The second novel's own Tom is someone else, so the series' Tom says nothing about him.
  expect((await request.post(`${API}/api/projects/${second.projectId}/bible`, { data: { kind: "character", name: "Tom" } })).ok()).toBe(true);
  await names(await card(request, first.chapterId, "The ferry", "14 June 1888"), { pov: "Mara", characters: "Mara, Tom", location: "Harbour" });
  await names(await card(request, second.chapterId, "The other Tom", "14 June 1888"), { pov: "Tom", characters: "Tom" });
  await names(await card(request, second.chapterId, "The crossing", "Day 400"), { pov: "Ash" });

  await page.goto(`/#/series/${series.id}/timeline`);
  const event = (title: string) => page.locator(".series-event").filter({ hasText: title });
  const ages = async () => {
    await expect(event("The ferry")).toContainText("POV: Mara (25 or 26) · Harbour");
    await expect(event("The ferry")).toContainText("Characters: Mara (25 or 26), Tom (not born yet)");
    await expect(event("The crossing")).toContainText("POV: Ash (35 or 36)");
    await expect(event("The other Tom")).not.toContainText("born");
    await expect(page.getByText("1 scene before someone was born.")).toBeVisible();
  };
  await ages();
  await context.setOffline(true);
  await page.getByRole("link", { name: "Story Guide" }).first().click();
  // Going back before the timeline has closed would leave the one already open.
  await expect(page.getByRole("region", { name: "Series timeline" })).toHaveCount(0);
  await page.goBack();
  await expect(page.getByText("Offline: showing the timeline last saved on this device.")).toBeVisible();
  await ages();
  await context.setOffline(false);
  await page.getByRole("complementary", { name: "Before someone was born" }).getByRole("link", { name: "The ferry" }).click();
  await expect(page).toHaveURL(new RegExp(`#/p/${first.projectId}/scenes/`));
});

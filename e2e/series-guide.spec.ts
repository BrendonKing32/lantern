// The series Story Guide against the real Worker: editing it from the shelf, and [[links]] in a
// novel that look in the novel's own guide first, then the series'.
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, newChapter, openChapter, saveState, serverChapter, unique, type Chapter } from "./lantern";

interface SeriesRef { id: string; title: string }

async function newSeries(request: APIRequestContext, title: string): Promise<SeriesRef> {
  const list = (await (await request.post(`${API}/api/series`, { data: { title } })).json()) as SeriesRef[];
  return list.find((s) => s.title === title)!;
}

async function join(request: APIRequestContext, projectId: string, seriesId: string | null) {
  expect((await request.put(`${API}/api/projects/${projectId}/series`, { data: { series_id: seriesId } })).ok()).toBe(true);
}

async function seriesEntry(request: APIRequestContext, seriesId: string, data: { name: string; kind?: string; aliases?: string[]; body?: string }) {
  const res = await request.post(`${API}/api/series/${seriesId}/entries`, { data: { kind: "character", ...data } });
  expect(res.ok()).toBe(true);
  return (await res.json()) as { id: string; name: string };
}

const peek = (page: Page) => page.locator("aside.peek");

/**
 * Come back to a tab. Headless Chromium keeps every page visible and focused and fires nothing on
 * bringToFront, so this also sends the focus event a browser sends when the writer returns.
 */
async function comeBack(page: Page) {
  await page.bringToFront();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
}

async function chooseView(page: Page, label: string) {
  const menu = page.locator(".view-menu");
  if (await menu.count()) {
    await menu.locator("summary").click();
    await menu.getByRole("group", { name: "View" }).getByRole("button", { name: label, exact: true }).click();
    return;
  }
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: label, exact: true }).click();
}

async function novelInSeries(request: APIRequestContext, text: string, seriesId: string): Promise<Chapter> {
  const chapter = await newChapter(request, text);
  await join(request, chapter.projectId, seriesId);
  return chapter;
}

test("edits a series Story Guide from the shelf and refuses a name it already uses", async ({ page, request }) => {
  const stamp = unique();
  const title = `Lamp cycle ${stamp}`;
  const series = await newSeries(request, title);
  await seriesEntry(request, series.id, { name: `Tobin ${stamp}` });

  await page.goto("/");
  await page.getByRole("region", { name: title }).getByRole("link", { name: `Story Guide for ${title}` }).click();
  await expect(page.getByRole("heading", { name: `${title}: Story Guide` })).toBeVisible();

  await page.getByRole("group", { name: "New series entry" }).getByRole("button", { name: "+ Character" }).click();
  const name = page.getByLabel("Name", { exact: true });
  await expect(name).toHaveValue("New character");
  await name.fill(`Mara ${stamp}`);
  await name.press("Enter");
  await page.getByPlaceholder("Other names, separated by commas").fill(`The Keeper ${stamp}`);
  await page.getByPlaceholder("Other names, separated by commas").press("Enter");
  await page.getByLabel("Notes").fill("Keeps the lamps in every book.");
  await expect(page.locator(".entry-status")).toHaveText("Saved");

  // A second entry can't take a name or alias the series guide already uses.
  await page.locator(".bible-item", { hasText: `Tobin ${stamp}` }).click();
  await name.fill(`the keeper ${stamp}`);
  await name.press("Enter");
  await expect(page.locator(".entry-status")).toContainText(`already used by the series entry “Mara ${stamp}”`);
  await expect(page.locator(".entry-status")).toContainText("Choose another name");

  const saved = (await (await request.get(`${API}/api/series/${series.id}/entries`)).json()) as { name: string; aliases: string[]; body: string }[];
  expect(saved.map((e) => e.name).sort()).toEqual([`Mara ${stamp}`, `Tobin ${stamp}`]);
  expect(saved.find((e) => e.name === `Mara ${stamp}`)).toMatchObject({ aliases: [`The Keeper ${stamp}`], body: "Keeps the lamps in every book." });
});

test("keeps a rename made while an earlier save of the entry is still in flight", async ({ page, request }) => {
  const stamp = unique();
  const title = `Lamp cycle ${stamp}`;
  const series = await newSeries(request, title);
  await seriesEntry(request, series.id, { name: `New character ${stamp}` });

  // Hold back the answer to the first save, so the writer changes another field meanwhile.
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  let renamed!: () => void;
  const renameDone = new Promise<void>((r) => (renamed = r));
  let saves = 0;
  await page.route("**/api/series-entries/*", async (route) => {
    if (route.request().method() !== "PATCH") return route.continue();
    const first = ++saves === 1;
    const response = await route.fetch();
    if (first) await held;
    await route.fulfill({ response });
    if (!first) renamed();
  });

  await page.goto("/");
  await page.getByRole("region", { name: title }).getByRole("link", { name: `Story Guide for ${title}` }).click();
  await page.locator(".bible-item", { hasText: `New character ${stamp}` }).click();
  const status = page.locator(".entry-status");
  const aliases = page.getByPlaceholder("Other names, separated by commas");
  await aliases.fill(`The Keeper ${stamp}`);
  await aliases.press("Enter");
  await expect(status).toHaveText("Saving");

  const name = page.getByLabel("Name", { exact: true });
  await name.fill(`Mara ${stamp}`);
  await name.press("Enter");
  // Give a rename sent alongside the held save time to land first, as it could for a writer.
  await Promise.race([renameDone, page.waitForTimeout(1000)]);
  await expect(status).toHaveText("Saving");
  release();

  await expect(status).toHaveText("Saved");
  await expect(name).toHaveValue(`Mara ${stamp}`);
  await expect(page.locator(".bible-item-name")).toHaveText([`Mara ${stamp}`]);
  await expect(page.locator(".bible-item-aka")).toHaveText([`The Keeper ${stamp}`]);
  const saved = (await (await request.get(`${API}/api/series/${series.id}/entries`)).json()) as { name: string; aliases: string[] }[];
  expect(saved).toEqual([expect.objectContaining({ name: `Mara ${stamp}`, aliases: [`The Keeper ${stamp}`] })]);
});

test("links reach the series guide, a novel's own entry hides it, and LinkPeek says which", async ({ page, request }) => {
  const stamp = unique();
  const series = await newSeries(request, `Saga ${stamp}`);
  await seriesEntry(request, series.id, { name: "Harbour", kind: "place", body: "Cold water, older than the town." });
  await seriesEntry(request, series.id, { name: "Mara", body: "The series' Mara." });
  const text = "[[Harbour|the harbour]] and [[Mara]] and [[Nobody]]";
  const chapter = await novelInSeries(request, text, series.id);
  // The novel's own Mara hides the series' one.
  expect((await request.post(`${API}/api/projects/${chapter.projectId}/bible`, { data: { name: "Mara", kind: "character", body: "This book's Mara." } })).ok()).toBe(true);

  const editor = await openChapter(page, chapter);
  await expect(editor.locator(".cm-wikilink-series")).toHaveText(["[[Harbour|the harbour]]"]);
  await expect(editor.locator(".cm-wikilink:not(.cm-wikilink-series):not(.cm-wikilink-missing)")).toHaveText(["[[Mara]]"]);
  await expect(editor.locator(".cm-wikilink-missing")).toHaveText(["[[Nobody]]"]);

  await editor.locator(".cm-wikilink", { hasText: "[[Mara]]" }).click();
  await expect(peek(page)).toHaveAttribute("aria-label", "Story Guide: Mara");
  await expect(peek(page)).toContainText("This book's Mara.");
  await expect(peek(page).getByRole("button", { name: "Edit in the story guide" })).toBeVisible();
  await page.keyboard.press("Escape");

  await editor.locator(".cm-wikilink-series").click();
  await expect(peek(page)).toHaveAttribute("aria-label", "Series Story Guide: Harbour");
  await expect(peek(page)).toContainText(`From the series “Saga ${stamp}” Story Guide`);
  await expect(peek(page)).toContainText("Cold water, older than the town.");

  // The novel's Story Guide lists the series entries apart, read-only, and says what is hidden.
  await chooseView(page, "Story Guide");
  const group = page.getByRole("group", { name: `From the series Saga ${stamp}` });
  await expect(group.locator(".bible-item-name")).toHaveText(["Harbour", "Mara"]);
  await group.locator(".bible-item", { hasText: "Mara" }).click();
  await expect(page.locator(".series-entry")).toContainText("links to this novel's own entry “Mara” instead");
  await expect(page.locator(".series-entry").getByRole("textbox")).toHaveCount(0);

  // Editing goes to the series guide, with a way back to the novel.
  await page.getByRole("button", { name: "Edit in the series guide" }).click();
  await expect(page.getByRole("heading", { name: `Saga ${stamp}: Story Guide` })).toBeVisible();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Mara");
  await page.getByRole("link", { name: /^← Back to/ }).click();
  await expect(page.locator(".cm-content")).toBeVisible();

  // Nothing about the chapter's text changed.
  expect((await serverChapter(request, chapter.chapterId)).content).toBe(text);

  // Typing [[ offers series entries too, marked as series.
  await chooseView(page, "Write");
  await page.locator(".cm-content").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" [[Har");
  await expect(page.locator(".cm-tooltip-autocomplete")).toContainText("place, series");
});

test("a novel moved between series links to its new guide, and a deleted entry stops resolving", async ({ page, request }) => {
  const stamp = unique();
  const first = await newSeries(request, `First ${stamp}`);
  const second = await newSeries(request, `Second ${stamp}`);
  await seriesEntry(request, first.id, { name: "Ash", body: "Ash of the first series." });
  await seriesEntry(request, second.id, { name: "Ash", body: "Ash of the second series." });
  const gone = await seriesEntry(request, second.id, { name: "Ember" });
  const text = "[[Ash]] met [[Ember]].";
  const chapter = await novelInSeries(request, text, first.id);

  const editor = await openChapter(page, chapter);
  await editor.locator(".cm-wikilink", { hasText: "[[Ash]]" }).click();
  await expect(peek(page)).toContainText("Ash of the first series.");
  await expect(editor.locator(".cm-wikilink-missing")).toHaveText(["[[Ember]]"]);

  await join(request, chapter.projectId, second.id);
  await page.reload();
  await expect(editor.locator(".cm-wikilink-series")).toHaveText(["[[Ash]]", "[[Ember]]"]);
  await editor.locator(".cm-wikilink", { hasText: "[[Ash]]" }).click();
  await expect(peek(page)).toContainText("Ash of the second series.");

  // Deleting a series entry from its guide leaves links to it as plain text.
  await page.goto(`/#/series/${second.id}/guide?entry=${gone.id}`);
  page.once("dialog", (dialog) => {
    expect(dialog.message()).toContain("Delete “Ember” from the series Story Guide?");
    void dialog.accept();
  });
  await page.getByRole("button", { name: "Delete" }).click();
  await expect(page.locator(".bible-item", { hasText: "Ember" })).toHaveCount(0);
  await openChapter(page, chapter);
  await expect(page.locator(".cm-wikilink-missing")).toHaveText(["[[Ember]]"]);

  // Out of every series, the novel's links fall back to its own guide alone.
  await join(request, chapter.projectId, null);
  await page.reload();
  await expect(page.locator(".cm-wikilink-missing")).toHaveText(["[[Ash]]", "[[Ember]]"]);
  expect((await serverChapter(request, chapter.chapterId)).content).toBe(text);
});

test("offline, series entries can be read but not changed", async ({ page, context, request }) => {
  const stamp = unique();
  const series = await newSeries(request, `Offline saga ${stamp}`);
  const entry = await seriesEntry(request, series.id, { name: "Wren", body: "Carries the map." });
  const chapter = await novelInSeries(request, "[[Wren]] left at dawn.", series.id);

  // Open the series guide and the novel once online, so both are on this device.
  await page.goto(`/#/series/${series.id}/guide?entry=${entry.id}&from=${chapter.projectId}`);
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Wren");
  const editor = await openChapter(page, chapter);

  await context.setOffline(true);
  await editor.locator(".cm-wikilink-series").click();
  await expect(peek(page)).toContainText("Carries the map.");
  await peek(page).getByRole("button", { name: "Edit in the series guide" }).click();

  await expect(page.getByText("Offline: series entries can be read but not changed.")).toBeVisible();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Wren");
  await expect(page.getByLabel("Name", { exact: true })).not.toBeEditable();
  await expect(page.getByLabel("Notes")).not.toBeEditable();
  await expect(page.getByRole("button", { name: "Delete" })).toBeDisabled();
  await expect(page.getByRole("group", { name: "New series entry" }).getByRole("button", { name: "+ Note" })).toBeDisabled();

  await context.setOffline(false);
  const saved = (await (await request.get(`${API}/api/series/${series.id}/entries`)).json()) as { name: string; body: string }[];
  expect(saved).toMatchObject([{ name: "Wren", body: "Carries the map." }]);
});

async function namedNovel(request: APIRequestContext, title: string, text: string, seriesId: string): Promise<Chapter> {
  const project = (await (await request.post(`${API}/api/projects`, { data: { title } })).json()) as { id: string };
  const detail = (await (await request.get(`${API}/api/projects/${project.id}`)).json()) as { chapters: { id: string }[] };
  const chapterId = detail.chapters[0].id;
  expect((await request.put(`${API}/api/chapters/${chapterId}`, { data: { content: text, baseVersion: 0 } })).ok()).toBe(true);
  await join(request, project.id, seriesId);
  return { projectId: project.id, chapterId };
}

test("a series entry lists the chapters across the series that mention it, by book", async ({ page, context, request }) => {
  const stamp = unique();
  const series = await newSeries(request, `Ash saga ${stamp}`);
  const entry = await seriesEntry(request, series.id, { name: "Ash", body: "Ash's notes don't count." });
  await namedNovel(request, `First ${stamp}`, "[[Ash]] lit the lamp.", series.id);
  const second = await namedNovel(request, `Second ${stamp}`, "Ash walked the quay, past the ashtray.", series.id);
  const third = await namedNovel(request, `Third ${stamp}`, "[[Ash]] is someone else here. Ash again.", series.id);
  expect((await request.post(`${API}/api/projects/${third.projectId}/bible`, { data: { name: "Ash", kind: "character" } })).ok()).toBe(true);
  const archived = await namedNovel(request, `Archived ${stamp}`, "Ash, years later.", series.id);
  expect((await request.patch(`${API}/api/projects/${archived.projectId}`, { data: { archived: true } })).ok()).toBe(true);

  await page.goto(`/#/series/${series.id}/guide?entry=${entry.id}`);
  const panel = page.getByRole("region", { name: "Mentioned in" });
  await expect(panel).toContainText("Counts saved chapters only.");
  const book1 = panel.getByRole("group", { name: `Book 1: First ${stamp}` });
  const book2 = panel.getByRole("group", { name: `Book 2: Second ${stamp}` });
  await expect(book1.locator(".mention-title")).toHaveText(["Chapter 1: Chapter 1"]);
  await expect(book1.locator(".mention-count")).toHaveText(["1 link"]);
  await expect(book2.locator(".mention-title")).toHaveText(["Chapter 1: Chapter 1"]);
  await expect(book2.locator(".mention-count")).toHaveText(["1 unlinked"]);
  // Book 3's own Ash hides the series entry there, so its chapters aren't listed.
  await expect(panel).toContainText(`In Book 3: Third ${stamp}, [[Ash]] links to that novel's own entry “Ash”, so those mentions aren't counted.`);
  await expect(panel.getByRole("group", { name: `Book 3: Third ${stamp}` })).toHaveCount(0);
  await expect(panel).toContainText("1 archived novel left out.");
  await expect(panel.getByRole("group", { name: `Book 4: Archived ${stamp}` })).toHaveCount(0);

  await panel.getByLabel("Include archived novels").check();
  await expect(panel.getByRole("group", { name: `Book 4: Archived ${stamp}` }).locator(".mention-count")).toHaveText(["1 unlinked"]);
  await expect(panel).not.toContainText("archived novel left out");

  // Opening a chapter goes to it in its novel.
  await book2.locator(".mention").click();
  await expect(page).toHaveURL(new RegExp(`#/p/${second.projectId}/${second.chapterId}$`));
  await expect(page.locator(".cm-content")).toContainText("Ash walked the quay");

  // Offline, the list says it needs a connection.
  await page.goBack();
  await expect(page.getByRole("region", { name: "Mentioned in" }).locator(".mention")).toHaveCount(2);
  await context.setOffline(true);
  await expect(page.getByRole("region", { name: "Mentioned in" }).getByRole("alert")).toHaveText("Finding mentions across the series needs a connection.");
  await context.setOffline(false);
});

test("a series entry opened inside a novel lists its mentions across the series and opens this novel's chapters in Write", async ({ page, request }) => {
  // docs/design/series-mentions-in-novel.md
  const stamp = unique();
  const series = await newSeries(request, `Ash saga ${stamp}`);
  await seriesEntry(request, series.id, { name: "Ash" });
  const first = await namedNovel(request, `First ${stamp}`, "[[Ash]] lit the lamp.", series.id);
  const second = await namedNovel(request, `Second ${stamp}`, "Ash walked the quay, past the ashtray.", series.id);
  const third = await namedNovel(request, `Third ${stamp}`, "[[Ash]] is someone else here. Ash again.", series.id);
  expect((await request.post(`${API}/api/projects/${third.projectId}/bible`, { data: { name: "Ash", kind: "character" } })).ok()).toBe(true);
  const archived = await namedNovel(request, `Archived ${stamp}`, "Ash, years later.", series.id);
  expect((await request.patch(`${API}/api/projects/${archived.projectId}`, { data: { archived: true } })).ok()).toBe(true);

  const openSeriesAsh = async (chapter: Chapter) => {
    await openChapter(page, chapter);
    await chooseView(page, "Story Guide");
    await page.getByRole("group", { name: `From the series Ash saga ${stamp}` }).locator(".bible-item", { hasText: "Ash" }).click();
    return page.locator(".series-entry").getByRole("region", { name: "Mentioned in" });
  };

  // In Book 2: the whole series, with this novel marked.
  let panel = await openSeriesAsh(second);
  const book1 = panel.getByRole("group", { name: `Book 1: First ${stamp}` });
  const book2 = panel.getByRole("group", { name: `Book 2: Second ${stamp}` });
  await expect(book1.locator(".mention-count")).toHaveText(["1 link"]);
  await expect(book1.locator(".series-mentions-book")).not.toContainText("(this novel)");
  await expect(book2.locator(".mention-count")).toHaveText(["1 unlinked"]);
  await expect(book2.locator(".series-mentions-book")).toContainText("(this novel)");
  await expect(panel).toContainText(`In Book 3: Third ${stamp}, [[Ash]] links to that novel's own entry “Ash”`);

  // This novel's chapter opens in Write.
  await book2.locator(".mention").click();
  await expect(page.locator(".cm-content")).toContainText("Ash walked the quay");
  await expect(page).toHaveURL(new RegExp(`#/p/${second.projectId}/${second.chapterId}$`));

  // Another novel's chapter opens that novel.
  panel = await openSeriesAsh(second);
  await panel.getByRole("group", { name: `Book 1: First ${stamp}` }).locator(".mention").click();
  await expect(page).toHaveURL(new RegExp(`#/p/${first.projectId}/${first.chapterId}$`));
  await expect(page.locator(".cm-content")).toContainText("lit the lamp");

  // In Book 3, the card says its own Ash takes over, and the list doesn't say it again.
  panel = await openSeriesAsh(third);
  await expect(page.locator(".series-entry")).toContainText("links to this novel's own entry “Ash” instead");
  await expect(panel.getByRole("group", { name: `Book 1: First ${stamp}` }).locator(".mention-count")).toHaveText(["1 link"]);
  await expect(panel).not.toContainText("In Book 3");

  // In the archived Book 4, archived novels are included from the start.
  panel = await openSeriesAsh(archived);
  await expect(panel.getByLabel("Include archived novels")).toBeChecked();
  const book4 = panel.getByRole("group", { name: `Book 4: Archived ${stamp}` });
  await expect(book4.locator(".mention-count")).toHaveText(["1 unlinked"]);
  await expect(book4.locator(".series-mentions-book")).toContainText("(this novel)");
});

test("an open novel picks up a series move made in another tab, and its text stays as written", async ({ context, page, request }) => {
  const stamp = unique();
  const withAsh = await newSeries(request, `Embers ${stamp}`);
  const withoutAsh = await newSeries(request, `Tides ${stamp}`);
  await seriesEntry(request, withAsh.id, { name: "Ash", body: "Ash of the embers." });
  await seriesEntry(request, withoutAsh.id, { name: "Wren" });
  const text = "[[Ash]] kept the fire.";
  const chapter = await novelInSeries(request, text, withAsh.id);
  const novel = ((await (await request.get(`${API}/api/projects/${chapter.projectId}`)).json()) as { project: { title: string } }).project.title;

  // The chapter open, its link on the series entry, and a sentence typed that hasn't saved yet.
  const editor = await openChapter(page, chapter);
  await expect(editor.locator(".cm-wikilink-series")).toHaveText(["[[Ash]]"]);
  await page.locator(".cm-content").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" The tide came in.");
  const written = `${text} The tide came in.`;

  // Moved elsewhere to a series without Ash. Back in this tab, without a reload, the link has no
  // entry now; the text, unsaved sentence included, is as written and still saves.
  await join(request, chapter.projectId, withoutAsh.id);
  await comeBack(page);
  await expect(editor.locator(".cm-wikilink-missing")).toHaveText(["[[Ash]]"]);
  await expect(editor.locator(".cm-line")).toHaveText([written]);
  await expect(saveState(page)).toHaveText("Saved");
  await expect.poll(async () => (await serverChapter(request, chapter.chapterId)).content).toBe(written);

  // Moved back from the shelf in another tab: the series mark returns, and [[As suggests Ash as a
  // series entry.
  const other = await context.newPage();
  await other.goto("/");
  const embers = other.getByRole("region", { name: `Embers ${stamp}` });
  const addNovel = embers.getByLabel("Add a novel");
  await expect(addNovel.locator(`option[value="${chapter.projectId}"]`)).toHaveText(`${novel} (moves from Tides ${stamp})`);
  await addNovel.selectOption(chapter.projectId);
  await expect(embers.locator(".book-name", { hasText: novel })).toBeVisible();
  await comeBack(page);
  await expect(editor.locator(".cm-wikilink-series")).toHaveText(["[[Ash]]"]);
  await expect(editor.locator(".cm-line")).toHaveText([written]);
  await page.locator(".cm-content").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" [[As");
  await expect(page.locator(".cm-tooltip-autocomplete")).toContainText("character, series");
  await page.keyboard.press("Escape");

  // Out of every series: the Story Guide view no longer lists From the series.
  await chooseView(page, "Story Guide");
  await expect(page.getByRole("group", { name: `From the series Embers ${stamp}` })).toBeVisible();
  await join(request, chapter.projectId, null);
  await comeBack(page);
  await expect(page.getByRole("group", { name: /^From the series/ })).toHaveCount(0);
  await other.close();
});

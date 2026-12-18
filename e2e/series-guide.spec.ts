// The series Story Guide against the real Worker: editing it from the shelf, and [[links]] in a
// novel that look in the novel's own guide first, then the series'.
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, newChapter, openChapter, serverChapter, type Chapter } from "./lantern";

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
  const stamp = Date.now();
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

test("links reach the series guide, a novel's own entry hides it, and LinkPeek says which", async ({ page, request }) => {
  const stamp = Date.now();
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
  const stamp = Date.now();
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
  const stamp = Date.now();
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

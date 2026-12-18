import { beforeEach, describe, expect, it } from "vitest";
import worker, { type Env } from "./index";
import type { Series, SeriesEntry, SeriesEntryMentions } from "../shared/types";
import { claudeDraftKey, snapshotKey } from "./db";
import { memoryR2, sqliteD1 } from "./testing/d1";

// A series entry's Mentioned in, on the real-SQLite D1 double with in-memory R2.

let db: ReturnType<typeof sqliteD1>;
let bucket: ReturnType<typeof memoryR2>;
let env: Env;
const ts = "2026-01-01T00:00:00.000Z";

function addNovel(id: string, title: string) {
  db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)").run(id, title, ts, ts);
}

function addChapter(projectId: string, id: string, position: number, text: string) {
  db.raw.prepare(
    "INSERT INTO chapters (id, project_id, title, position, word_count, version, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1, ?, ?)",
  ).run(id, projectId, `Chapter ${id}`, position, ts, ts);
  bucket.objects.set(`projects/${projectId}/chapters/${id}.md`, text);
}

function addNovelEntry(projectId: string, id: string, name: string, aliases: string[] = [], body = "") {
  db.raw.prepare(
    "INSERT INTO bible_entries (id, project_id, kind, name, aliases, body, created_at, updated_at) VALUES (?, ?, 'character', ?, ?, ?, ?, ?)",
  ).run(id, projectId, name, JSON.stringify(aliases), body, ts, ts);
}

beforeEach(() => {
  db = sqliteD1();
  db.raw.exec("PRAGMA foreign_keys = ON");
  bucket = memoryR2();
  env = { DB: db, BUCKET: bucket, DEV_BYPASS: "true" } as unknown as Env;
});

async function call(path: string, method = "GET", body?: unknown) {
  return worker.fetch(new Request(`https://lantern.test${path}`, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
  }), env);
}

async function ok<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const res = await call(path, method, body);
  expect(res.status, await res.clone().text()).toBeLessThan(300);
  return res.json() as Promise<T>;
}

async function newSeries(title: string, novels: string[]): Promise<Series> {
  const list = await ok<Series[]>("/api/series", "POST", { title });
  const series = list[list.length - 1];
  for (const id of novels) await ok(`/api/projects/${id}/series`, "PUT", { series_id: series.id });
  return series;
}

const newEntry = (seriesId: string, name: string, aliases: string[] = [], body = "") =>
  ok<SeriesEntry>(`/api/series/${seriesId}/entries`, "POST", { name, kind: "character", aliases, body });

const mentions = (entryId: string, extra = "") => ok<SeriesEntryMentions>(`/api/series-entries/${entryId}/mentions${extra ? `?${extra}` : ""}`);

async function allPages(entryId: string, extra = "") {
  const pages = [await mentions(entryId, extra)];
  while (pages.at(-1)!.next_cursor) pages.push(await mentions(entryId, `${extra}&cursor=${pages.at(-1)!.next_cursor}`));
  return pages;
}

const rows = (page: SeriesEntryMentions) => page.mentions.map((m) => [m.project_id, m.chapter_id, m.chapter, m.links, m.plain]);

/**
 * Book order: "first", "second", then "archived" (archived) and "gone" (soft-deleted).
 * "elsewhere" is in no series. Ash is a series entry also called Ashen.
 */
async function ashSeries() {
  addNovel("first", "The Lamplighter");
  addNovel("second", "The Harbour");
  addNovel("archived", "Old Lamps");
  addNovel("gone", "Deleted Lamps");
  addNovel("elsewhere", "Another Lamp");
  addChapter("first", "f1", 0, "[[Ash]] came in. Then [[ashen|the grey one]] sat.");
  addChapter("first", "f2", 1, "A deleted chapter about Ash.");
  addChapter("first", "f3", 2, "No one here. Ashtray, flash, ash-blond.");
  addChapter("first", "f4", 3, "Ash, and ASH again.");
  addChapter("second", "s1", 0, "Ashen light, and Ash.");
  addChapter("archived", "a1", 0, "Ash in an archived book.");
  addChapter("gone", "g1", 0, "Ash in a deleted book.");
  addChapter("elsewhere", "e1", 0, "Ash in another series.");
  const series = await newSeries("Lamp cycle", ["first", "second", "archived", "gone"]);
  db.raw.prepare("UPDATE chapters SET deleted_at = ? WHERE id = 'f2'").run(ts);
  db.raw.prepare("UPDATE projects SET archived_at = ? WHERE id = 'archived'").run(ts);
  db.raw.prepare("UPDATE projects SET deleted_at = ? WHERE id = 'gone'").run(ts);
  const ash = await newEntry(series.id, "Ash", ["Ashen"], "Ash's notes mention Ash.");
  return { series, ash };
}

describe("series entry mentions", () => {
  it("counts links and unlinked mentions across the series in book and chapter order", async () => {
    const { ash } = await ashSeries();
    const page = await mentions(ash.id);
    expect(page.books).toEqual([
      { id: "first", title: "The Lamplighter", book: 1, archived: false },
      { id: "second", title: "The Harbour", book: 2, archived: false },
    ]);
    expect(page).toMatchObject({ archived_left_out: 1, chapters: 4, searched: 4, hidden: [], next_cursor: null });
    expect(rows(page)).toEqual([
      // f2 is deleted, so f3 is chapter 2 and f4 chapter 3; "Ashtray" and "flash" aren't Ash.
      ["first", "f1", 1, 2, 0],
      ["first", "f3", 2, 0, 1],
      ["first", "f4", 3, 0, 2],
      // Chapter numbers start again in the next novel.
      ["second", "s1", 1, 0, 2],
    ]);
    expect(page.mentions[0].chapter_title).toBe("Chapter f1");
  });

  it("doesn't count a name a novel's own entry uses there, and says where", async () => {
    const { ash } = await ashSeries();
    addNovelEntry("second", "n-ashen", "Grey Lady", ["Ashen"]);
    const page = await mentions(ash.id);
    expect(page.hidden).toEqual([{ project_id: "second", names: [{ name: "Ashen", by: "Grey Lady" }] }]);
    // In Book 2 only "Ash" still counts; in Book 1 "Ashen" still counts.
    expect(rows(page)).toEqual([
      ["first", "f1", 1, 2, 0],
      ["first", "f3", 2, 0, 1],
      ["first", "f4", 3, 0, 2],
      ["second", "s1", 1, 0, 1],
    ]);
  });

  it("leaves a novel's chapters unread when its own entries use every name, and a deleted novel entry hides nothing", async () => {
    const { ash } = await ashSeries();
    addNovelEntry("second", "n-ash", "Ash", ["Ashen"]);
    const hiddenAll = await mentions(ash.id);
    expect(hiddenAll.hidden).toEqual([{ project_id: "second", names: [{ name: "Ash", by: "Ash" }, { name: "Ashen", by: "Ash" }] }]);
    expect(hiddenAll).toMatchObject({ chapters: 3, searched: 3 });
    expect(hiddenAll.mentions.map((m) => m.project_id)).not.toContain("second");

    db.raw.prepare("UPDATE bible_entries SET deleted_at = ? WHERE id = 'n-ash'").run(ts);
    const back = await mentions(ash.id);
    expect(back.hidden).toEqual([]);
    expect(back.mentions.at(-1)).toMatchObject({ project_id: "second", chapter_id: "s1", plain: 2 });
  });

  it("includes archived novels only when asked, never deleted chapters, soft-deleted novels or novels outside the series", async () => {
    const { ash } = await ashSeries();
    const without = await mentions(ash.id);
    expect(without.mentions.map((m) => m.chapter_id)).toEqual(["f1", "f3", "f4", "s1"]);
    const withArchived = await mentions(ash.id, "archived=1");
    expect(withArchived.archived_left_out).toBe(0);
    expect(withArchived.books.map((b) => [b.id, b.book, b.archived])).toEqual([["first", 1, false], ["second", 2, false], ["archived", 3, true]]);
    expect(withArchived.mentions.map((m) => m.chapter_id)).toEqual(["f1", "f3", "f4", "s1", "a1"]);
  });

  it("never counts AI drafts, History copies or entry notes", async () => {
    addNovel("one", "One");
    addChapter("one", "o1", 0, "Nothing to see.");
    const series = await newSeries("Quiet", ["one"]);
    const entry = await newEntry(series.id, "Secretword", [], "Secretword in the series notes.");
    addNovelEntry("one", "n-other", "Other", [], "Secretword in the novel's notes.");
    bucket.objects.set(claudeDraftKey("one", "o1"), "[[Secretword]] in a draft");
    bucket.objects.set(snapshotKey("one", "o1", "x"), "Secretword in history");
    const page = await mentions(entry.id);
    expect(page).toMatchObject({ chapters: 1, searched: 1, mentions: [], hidden: [], next_cursor: null });
  });

  it("reads a limited number of chapters per page, across a novel boundary, without skipping or repeating", async () => {
    addNovel("one", "One");
    addNovel("two", "Two");
    for (let i = 0; i < 15; i++) addChapter("one", `o${i}`, i, `Ash ${i}`);
    for (let i = 0; i < 15; i++) addChapter("two", `t${i}`, i, i % 2 ? "nobody" : `[[Ash]] ${i}`);
    const series = await newSeries("Pair", ["one", "two"]);
    const ash = await newEntry(series.id, "Ash");
    const pages = await allPages(ash.id);
    expect(pages.map((p) => p.searched)).toEqual([20, 30]);
    expect(pages[0].mentions.at(-1)).toMatchObject({ project_id: "two", chapter: 5 });
    expect(pages[1].mentions[0]).toMatchObject({ project_id: "two", chapter: 7 });
    const seen = pages.flatMap((p) => p.mentions.map((m) => m.chapter_id));
    expect(seen).toHaveLength(23);
    expect(new Set(seen).size).toBe(23);
  });

  it("never returns more than 50 chapters a page; the 20-chapter limit comes first", async () => {
    addNovel("long", "Long");
    for (let i = 0; i < 60; i++) addChapter("long", `l${i}`, i, "Ash");
    const series = await newSeries("Long", ["long"]);
    const ash = await newEntry(series.id, "Ash");
    // A result is a whole chapter and a page reads at most 20, so the 50-result limit is a backstop.
    const pages = await allPages(ash.id);
    expect(pages.map((p) => p.mentions.length)).toEqual([20, 20, 20]);
    expect(pages.flatMap((p) => p.mentions).map((m) => m.chapter)).toEqual(Array.from({ length: 60 }, (_, i) => i + 1));
  });

  it("refuses a cursor after the entry is renamed or the tick box changes (400), and after chapters are reordered (409)", async () => {
    addNovel("long", "Long");
    for (let i = 0; i < 25; i++) addChapter("long", `l${i}`, i, "Ash");
    const series = await newSeries("Long", ["long"]);
    const ash = await newEntry(series.id, "Ash");
    const first = await mentions(ash.id);
    expect(first.next_cursor).not.toBeNull();
    expect((await call(`/api/series-entries/${ash.id}/mentions?archived=1&cursor=${first.next_cursor}`)).status).toBe(400);
    expect((await call(`/api/series-entries/${ash.id}/mentions?cursor=nonsense`)).status).toBe(400);

    db.raw.prepare("UPDATE chapters SET position = 99 WHERE id = 'l20'").run();
    const reordered = await call(`/api/series-entries/${ash.id}/mentions?cursor=${first.next_cursor}`);
    expect(reordered.status).toBe(409);
    expect((await reordered.json() as { error: string }).error).toContain("Search again");

    await ok(`/api/series-entries/${ash.id}`, "PATCH", { name: "Ashe" });
    const renamed = await call(`/api/series-entries/${ash.id}/mentions?cursor=${first.next_cursor}`);
    expect(renamed.status).toBe(400);
    expect((await renamed.json() as { error: string }).error).toContain("Search again");
  });

  it("answers 404 for an unknown or deleted series entry, and an empty list for an empty series", async () => {
    expect((await call("/api/series-entries/nope/mentions")).status).toBe(404);
    const series = await newSeries("Empty", []);
    const ash = await newEntry(series.id, "Ash");
    expect(await mentions(ash.id)).toEqual({
      books: [], archived_left_out: 0, chapters: 0, searched: 0, hidden: [], mentions: [], next_cursor: null,
    });
    await ok(`/api/series-entries/${ash.id}`, "DELETE");
    expect((await call(`/api/series-entries/${ash.id}/mentions`)).status).toBe(404);
  });
});

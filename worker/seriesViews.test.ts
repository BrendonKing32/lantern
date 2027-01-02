import { beforeEach, describe, expect, it } from "vitest";
import worker, { type Env } from "./index";
import type { Series, SeriesSearchPage, SeriesTimeline } from "../shared/types";
import { memoryR2, sqliteD1 } from "./testing/d1";

// Series search and the series timeline, on the real-SQLite D1 double with in-memory R2.

let db: ReturnType<typeof sqliteD1>;
let bucket: ReturnType<typeof memoryR2>;
let env: Env;
const ts = "2026-01-01T00:00:00.000Z";

function addNovel(id: string, title: string) {
  db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)").run(id, title, ts, ts);
}

function addChapter(projectId: string, id: string, position: number, text: string, version = 1) {
  db.raw.prepare(
    "INSERT INTO chapters (id, project_id, title, position, word_count, version, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?)",
  ).run(id, projectId, `Chapter ${id}`, position, version, ts, ts);
  bucket.objects.set(`projects/${projectId}/chapters/${id}.md`, text);
}

function addScene(projectId: string, id: string, chapterId: string | null, position: number, storyTime = "", extra: { pov?: string; minutes?: number } = {}) {
  db.raw.prepare(
    `INSERT INTO scenes (id, project_id, chapter_id, title, pov, position, story_time, story_minutes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, projectId, chapterId, `Scene ${id}`, extra.pov ?? "", position, storyTime, extra.minutes ?? null, ts, ts);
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

const search = (seriesId: string, q: string, extra = "") =>
  ok<SeriesSearchPage>(`/api/series/${seriesId}/search?q=${encodeURIComponent(q)}${extra}`);

async function allPages(seriesId: string, q: string, extra = "") {
  const pages = [await search(seriesId, q, extra)];
  while (pages.at(-1)!.next_cursor) pages.push(await search(seriesId, q, `${extra}&cursor=${pages.at(-1)!.next_cursor}`));
  return pages;
}

/**
 * Book order: "second" was added first but is moved to Book 2. "archived" is Book 3 and archived;
 * "gone" is Book 4 and soft-deleted; "elsewhere" is in no series.
 */
async function lampSeries() {
  addNovel("first", "The Lamplighter");
  addNovel("second", "The Harbour");
  addNovel("archived", "Old Lamps");
  addNovel("gone", "Deleted Lamps");
  addNovel("elsewhere", "Another Lamp");
  addChapter("first", "f1", 0, "The lamp was lit.\nNo light here.");
  addChapter("first", "f2", 1, "A deleted lamp.");
  addChapter("first", "f3", 2, "Another lamp, and a LAMP.");
  addChapter("second", "s1", 0, "Lamp at the harbour.");
  addChapter("archived", "a1", 0, "An archived lamp.");
  addChapter("gone", "g1", 0, "A soft-deleted lamp.");
  addChapter("elsewhere", "e1", 0, "A lamp in another novel.");
  const series = await newSeries("Lamp cycle", ["second", "first", "archived", "gone"]);
  await ok(`/api/series/${series.id}/books`, "PUT", { project_ids: ["first", "second", "archived", "gone"] });
  db.raw.prepare("UPDATE chapters SET deleted_at = ? WHERE id = 'f2'").run(ts);
  db.raw.prepare("UPDATE projects SET archived_at = ? WHERE id = 'archived'").run(ts);
  db.raw.prepare("UPDATE projects SET deleted_at = ? WHERE id = 'gone'").run(ts);
  return series;
}

describe("series search", () => {
  it("searches saved chapter text across the series in book and reading order, naming novel and chapter", async () => {
    const series = await lampSeries();
    const page = await search(series.id, "lamp");
    expect(page.books).toEqual([
      { id: "first", title: "The Lamplighter", book: 1, archived: false },
      { id: "second", title: "The Harbour", book: 2, archived: false },
    ]);
    expect(page).toMatchObject({ archived_left_out: 1, chapters: 3, searched: 3, next_cursor: null });
    expect(page.matches.map((m) => [m.project_id, m.chapter_id, m.chapter, m.line])).toEqual([
      ["first", "f1", 1, 1],
      // f2 is deleted, so f3 is chapter 2 of its novel.
      ["first", "f3", 2, 1],
      ["first", "f3", 2, 1],
      // Chapter numbers start again in the next novel.
      ["second", "s1", 1, 1],
    ]);
    expect(page.matches[0]).toMatchObject({ chapter_title: "Chapter f1", excerpt: "The lamp was lit.", quote: "The lamp was lit.", occurrence: 0 });
  });

  it("numbers the copies of a line that repeats in a saved chapter", async () => {
    addNovel("first", "The Lamplighter");
    addChapter("first", "f1", 0, '"No."\n\nShe turned away.\n\n"No."\n\nHe followed.\n\n"No."\n\nThe door shut.');
    // The stretch for the short line also sits inside this longer one, before it.
    addChapter("first", "f2", 1, 'He said "No." and left.\n"No."');
    const series = await newSeries("Refusals", ["first"]);
    const page = await search(series.id, "No.");
    expect(page.matches.map((m) => [m.chapter_id, m.quote, m.occurrence])).toEqual([
      ["f1", '"No."', 0],
      ["f1", '"No."', 1],
      ["f1", '"No."', 2],
      ["f2", 'He said "No." and left.', 0],
      ["f2", '"No."', 1],
    ]);
  });

  it("counts copies from the start of the chapter on a later page", async () => {
    addNovel("first", "The Lamplighter");
    addChapter("first", "f1", 0, Array.from({ length: 55 }, () => '"No."').join("\n"));
    const series = await newSeries("Refusals", ["first"]);
    const pages = await allPages(series.id, "No.");
    expect(pages).toHaveLength(2);
    expect(pages.flatMap((p) => p.matches.map((m) => m.occurrence))).toEqual(Array.from({ length: 55 }, (_, i) => i));
  });

  it("leaves out deleted chapters, soft-deleted novels, novels outside the series and other private text", async () => {
    const series = await lampSeries();
    // An AI draft, a History copy and a reader comment's text are kept under other keys.
    bucket.objects.set("projects/first/chapters/f1/claude-draft.md", "secretword in a draft");
    bucket.objects.set("projects/first/chapters/f1/history/x.md", "secretword in history");
    db.raw.prepare("INSERT INTO bible_entries (id, project_id, kind, name, aliases, body, created_at, updated_at) VALUES ('n', 'first', 'note', 'secretword', '[]', 'secretword', ?, ?)").run(ts, ts);
    expect((await search(series.id, "secretword")).matches).toEqual([]);
    const ids = (await search(series.id, "lamp", "&archived=1")).matches.map((m) => m.chapter_id);
    expect(ids).not.toContain("f2");
    expect(ids).not.toContain("g1");
    expect(ids).not.toContain("e1");
  });

  it("includes archived novels only when asked, in their book place", async () => {
    const series = await lampSeries();
    const page = await search(series.id, "lamp", "&archived=1");
    expect(page.books.map((b) => [b.id, b.book, b.archived])).toEqual([["first", 1, false], ["second", 2, false], ["archived", 3, true]]);
    expect(page.archived_left_out).toBe(0);
    expect(page.matches.at(-1)).toMatchObject({ project_id: "archived", chapter_id: "a1", chapter: 1 });
  });

  it("matches case only when asked", async () => {
    const series = await lampSeries();
    expect((await search(series.id, "LAMP", "&case=1")).matches.map((m) => m.chapter_id)).toEqual(["f3"]);
    expect((await search(series.id, "LAMP")).matches).toHaveLength(4);
  });

  it("pages across a novel boundary without skipping or repeating a match", async () => {
    addNovel("one", "One");
    addNovel("two", "Two");
    addChapter("one", "o1", 0, Array.from({ length: 30 }, (_, i) => `lamp one ${i}`).join("\n"));
    addChapter("two", "t1", 0, Array.from({ length: 30 }, (_, i) => `lamp two ${i}`).join("\n"));
    const series = await newSeries("Pair", ["one", "two"]);
    const pages = await allPages(series.id, "lamp");
    expect(pages.map((p) => p.matches.length)).toEqual([50, 10]);
    expect(pages[0]).toMatchObject({ searched: 1 });
    expect(pages[1]).toMatchObject({ searched: 2, next_cursor: null });
    const seen = pages.flatMap((p) => p.matches.map((m) => `${m.chapter_id}:${m.line}`));
    expect(new Set(seen).size).toBe(60);
    expect(seen.slice(28, 32)).toEqual(["o1:29", "o1:30", "t1:1", "t1:2"]);
  });

  it("reads a limited number of chapters per page", async () => {
    addNovel("long", "Long");
    for (let i = 0; i < 25; i++) addChapter("long", `l${i}`, i, i === 24 ? "the lamp at last" : "nothing here");
    const series = await newSeries("Long", ["long"]);
    const pages = await allPages(series.id, "lamp");
    expect(pages).toHaveLength(2);
    expect(pages[0]).toMatchObject({ matches: [], searched: 20 });
    expect(pages[1].matches.map((m) => m.chapter)).toEqual([25]);
  });

  it("refuses a page from another search or after the text it stopped in was saved again", async () => {
    addNovel("one", "One");
    addChapter("one", "o1", 0, Array.from({ length: 60 }, () => "lamp").join("\n"));
    const series = await newSeries("One", ["one"]);
    const first = await search(series.id, "lamp");
    expect((await call(`/api/series/${series.id}/search?q=lamps&cursor=${first.next_cursor}`)).status).toBe(400);
    db.raw.prepare("UPDATE chapters SET version = 2 WHERE id = 'o1'").run();
    const res = await call(`/api/series/${series.id}/search?q=lamp&cursor=${first.next_cursor}`);
    expect(res.status).toBe(409);
    expect((await res.json() as { error: string }).error).toContain("Search again");
  });

  it("answers an empty series, an empty query and an unknown series", async () => {
    const series = await newSeries("Empty", []);
    expect(await search(series.id, "lamp")).toEqual({ books: [], archived_left_out: 0, chapters: 0, searched: 0, matches: [], next_cursor: null });
    expect((await call(`/api/series/${series.id}/search?q=%20`)).status).toBe(400);
    expect((await call(`/api/series/${series.id}/search?q=${"x".repeat(201)}`)).status).toBe(400);
    expect((await call("/api/series/nope/search?q=lamp")).status).toBe(404);
  });
});

describe("series timeline", () => {
  it("lists every scene card of the series' live novels and chapters, with book and chapter order", async () => {
    const series = await lampSeries();
    addScene("first", "x1", "f1", 0, "14 June 1888");
    addScene("first", "x2", "f2", 0, "15 June 1888"); // in a deleted chapter
    addScene("first", "x3", null, 0, "Day 3", { minutes: 90 }); // not in a chapter
    addScene("second", "y1", "s1", 0, "");
    addScene("archived", "z1", "a1", 0, "1 May 1890");
    addScene("gone", "g", "g1", 0, "1 May 1890");
    addScene("elsewhere", "e", "e1", 0, "1 May 1890");
    const timeline = await ok<SeriesTimeline>(`/api/series/${series.id}/timeline`);
    expect(timeline.books.map((b) => [b.id, b.book])).toEqual([["first", 1], ["second", 2]]);
    expect(timeline.archived_left_out).toBe(1);
    expect(timeline.chapters.map((c) => c.id)).toEqual(["f1", "f3", "s1"]);
    expect(timeline.scenes.map((s) => s.id).sort()).toEqual(["x1", "x3", "y1"]);
    expect(timeline.scenes.find((s) => s.id === "x3")).toMatchObject({ chapter_id: null, story_time: "Day 3", story_minutes: 90 });

    const all = await ok<SeriesTimeline>(`/api/series/${series.id}/timeline?archived=1`);
    expect(all.books.map((b) => [b.id, b.book, b.archived])).toEqual([["first", 1, false], ["second", 2, false], ["archived", 3, true]]);
    expect(all.scenes.map((s) => s.id).sort()).toEqual(["x1", "x3", "y1", "z1"]);
  });

  it("answers an empty series and an unknown one", async () => {
    const series = await newSeries("Empty", []);
    expect(await ok(`/api/series/${series.id}/timeline`)).toEqual({ books: [], archived_left_out: 0, chapters: [], scenes: [], own_names: [] });
    expect((await call("/api/series/nope/timeline")).status).toBe(404);
  });
});

describe("ages on the series timeline", () => {
  it("sends each card's characters, and the names the series' novels give their own entries", async () => {
    const series = await lampSeries();
    addScene("first", "sc", "f1", 0, "14 June 1888", { pov: "Mara" });
    db.raw.exec("UPDATE scenes SET characters = 'Mara, Tom'");
    await ok("/api/projects/second/bible", "POST", { kind: "character", name: "Tom", aliases: ["Tommy"] });
    const gone = await ok<{ id: string }>("/api/projects/first/bible", "POST", { kind: "character", name: "Mara" });
    await ok(`/api/bible/${gone.id}`, "DELETE");
    await ok("/api/projects/archived/bible", "POST", { kind: "character", name: "Old Tom" });
    const timeline = await ok<SeriesTimeline>(`/api/series/${series.id}/timeline`);
    expect(timeline.scenes.map((s) => s.characters)).toEqual(["Mara, Tom"]);
    expect(timeline.own_names).toEqual([{ project_id: "second", name: "Tom" }, { project_id: "second", name: "Tommy" }]);
  });
});

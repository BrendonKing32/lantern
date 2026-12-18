import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "./index";
import { createMcpServer } from "./mcp/server";
import { memoryR2, sqliteD1 } from "./testing/d1";

// The connector's search_series and get_series_timeline, on the real-SQLite D1 double with
// in-memory R2.

const ts = "2026-11-01T00:00:00.000Z";
let db: ReturnType<typeof sqliteD1>;
let bucket: ReturnType<typeof memoryR2>;
let env: Env;

function novel(id: string, title: string) {
  db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)").run(id, title, ts, ts);
}

function member(projectId: string, seriesId: string, position: number) {
  db.raw.prepare("INSERT INTO series_books (project_id, series_id, position, added_at) VALUES (?, ?, ?, ?)").run(projectId, seriesId, position, ts);
}

function chapter(projectId: string, id: string, position: number, text: string) {
  db.raw.prepare(
    "INSERT INTO chapters (id, project_id, title, position, word_count, version, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1, ?, ?)",
  ).run(id, projectId, `Chapter ${id}`, position, ts, ts);
  bucket.objects.set(`projects/${projectId}/chapters/${id}.md`, text);
}

function scene(projectId: string, id: string, chapterId: string | null, position: number, storyTime = "") {
  db.raw.prepare(
    `INSERT INTO scenes (id, project_id, chapter_id, title, summary, position, story_time, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, projectId, chapterId, `Scene ${id}`, `About ${id}`, position, storyTime, ts, ts);
}

/**
 * The Lamp Cycle: "first" is Book 1, "second" Book 2, "old" Book 3 and archived, "gone" Book 4 and
 * soft-deleted. "alone" is in no series; "tides" is another series.
 */
beforeEach(() => {
  db = sqliteD1();
  bucket = memoryR2();
  env = { DB: db, BUCKET: bucket, ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
  for (const [id, title] of [["first", "The Lamplighter"], ["second", "The Harbour"], ["old", "Old Lamps"],
    ["gone", "Deleted Lamps"], ["alone", "Another Lamp"], ["sea", "Sea Lamps"]]) novel(id, title);
  db.raw.prepare("INSERT INTO series (id, title, position, created_at, updated_at) VALUES ('lamps', 'The Lamp Cycle', 0, ?, ?)").run(ts, ts);
  db.raw.prepare("INSERT INTO series (id, title, position, created_at, updated_at) VALUES ('tides', 'The Tide Books', 1, ?, ?)").run(ts, ts);
  // Added out of order: positions decide book order.
  member("second", "lamps", 1);
  member("first", "lamps", 0);
  member("old", "lamps", 2);
  member("gone", "lamps", 3);
  member("sea", "tides", 0);
  db.raw.prepare("UPDATE projects SET archived_at = ? WHERE id = 'old'").run(ts);
  db.raw.prepare("UPDATE projects SET deleted_at = ? WHERE id = 'gone'").run(ts);
});

async function call(name: string, args: Record<string, unknown>) {
  const server = createMcpServer(env, { canWrite: false });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(a);
  const r = await client.callTool({ name, arguments: args });
  const text = (r as { content: { text: string }[] }).content[0].text;
  return r.isError ? { error: text } : JSON.parse(text);
}

type Match = { novel_id: string; novel_title: string; book: number; chapter_id: string; chapter: number; chapter_title: string; line: number; text: string };
type Page = {
  series: { id: string; title: string };
  novels: { novel_id: string; book: number; archived: boolean }[];
  archived_left_out: number;
  matches: Match[];
  total: number;
  complete: boolean;
  stopped_because: string | null;
  chapters: number;
  chapters_searched: number;
  chapters_scanned: number;
  next_cursor: string | null;
  error?: string;
};

async function allPages(args: Record<string, unknown>): Promise<Page[]> {
  const pages: Page[] = [await call("search_series", args)];
  while (pages.at(-1)!.next_cursor) pages.push(await call("search_series", { ...args, cursor: pages.at(-1)!.next_cursor }));
  return pages;
}

const where = (m: Match) => `${m.novel_id}:${m.chapter}:${m.line}`;

function lampSeriesText() {
  chapter("first", "f1", 0, "The lamp was lit.\nNo light here.");
  chapter("first", "f2", 1, "A deleted lamp.");
  chapter("first", "f3", 2, "Another lamp, and a LAMP.");
  db.raw.prepare("UPDATE chapters SET deleted_at = ? WHERE id = 'f2'").run(ts);
  chapter("second", "s1", 0, "Lamp at the harbour.");
  chapter("old", "o1", 0, "An old lamp.");
  chapter("gone", "g1", 0, "A gone lamp.");
  chapter("alone", "a1", 0, "A lamp elsewhere.");
  chapter("sea", "t1", 0, "A sea lamp.");
}

describe("search_series", () => {
  it("searches the series' novels in book order, naming novel, book and per-novel chapter", async () => {
    lampSeriesText();
    const page: Page = await call("search_series", { series_id: "lamps", query: "lamp" });
    expect(page.series).toEqual({ id: "lamps", title: "The Lamp Cycle" });
    expect(page.novels).toEqual([
      { novel_id: "first", title: "The Lamplighter", book: 1, archived: false },
      { novel_id: "second", title: "The Harbour", book: 2, archived: false },
    ]);
    expect(page.archived_left_out).toBe(1);
    // f2 is deleted, so f3 is chapter 2 of its novel; numbering restarts at 1 in Book 2.
    expect(page.matches.map(where)).toEqual(["first:1:1", "first:2:1", "first:2:1", "second:1:1"]);
    expect(page.matches[3]).toEqual({
      novel_id: "second", novel_title: "The Harbour", book: 2, chapter_id: "s1", chapter: 1,
      chapter_title: "Chapter s1", line: 1, text: "Lamp at the harbour.",
    });
    expect(page).toMatchObject({ total: 4, complete: true, stopped_because: null, chapters: 3, chapters_searched: 3, next_cursor: null });
    expect(JSON.stringify(page)).not.toMatch(/deleted lamp|gone lamp|lamp elsewhere|sea lamp|old lamp/i);
  });

  it("finds the series from any novel in it, and honours match_case", async () => {
    lampSeriesText();
    const page: Page = await call("search_series", { novel_id: "second", query: "LAMP", match_case: true });
    expect(page.series.id).toBe("lamps");
    expect(page.matches.map(where)).toEqual(["first:2:1"]);
  });

  it("includes archived novels in their book place only when asked", async () => {
    lampSeriesText();
    const page: Page = await call("search_series", { series_id: "lamps", query: "lamp", include_archived: true });
    expect(page.novels.map((n) => [n.novel_id, n.book, n.archived])).toEqual([["first", 1, false], ["second", 2, false], ["old", 3, true]]);
    expect(page.archived_left_out).toBe(0);
    expect(page.matches.map(where).at(-1)).toBe("old:1:1");
    // An archived novel names its series, but is still left out unless asked for.
    const fromArchived: Page = await call("search_series", { novel_id: "old", query: "old lamp" });
    expect(fromArchived.matches).toEqual([]);
    expect(fromArchived.archived_left_out).toBe(1);
  });

  it("refuses a novel outside any series, a soft-deleted novel, an unknown series, and both or neither id", async () => {
    lampSeriesText();
    expect((await call("search_series", { novel_id: "alone", query: "lamp" })).error).toMatch(/isn't in a series.*search_book/);
    expect((await call("search_series", { novel_id: "gone", query: "lamp" })).error).toMatch(/not found/i);
    expect((await call("search_series", { series_id: "nope", query: "lamp" })).error).toMatch(/series wasn't found.*list_novels/);
    expect((await call("search_series", { query: "lamp" })).error).toMatch(/either series_id or novel_id/);
    expect((await call("search_series", { series_id: "lamps", novel_id: "first", query: "lamp" })).error).toMatch(/either series_id or novel_id/);
  });

  it("pages across a novel boundary with nothing skipped or repeated", async () => {
    chapter("first", "f1", 0, Array.from({ length: 30 }, () => "lamp").join("\n"));
    chapter("first", "f2", 1, Array.from({ length: 30 }, () => "lamp").join("\n"));
    chapter("second", "s1", 0, Array.from({ length: 30 }, () => "lamp").join("\n"));
    const pages = await allPages({ series_id: "lamps", query: "lamp" });
    expect(pages.map((p) => p.matches.length)).toEqual([50, 40]);
    expect(pages[0]).toMatchObject({ complete: false, stopped_because: "match_limit", chapters_searched: 1 });
    const seen = pages.flatMap((p) => p.matches.map(where));
    const expected = [
      ...Array.from({ length: 30 }, (_, i) => `first:1:${i + 1}`),
      ...Array.from({ length: 30 }, (_, i) => `first:2:${i + 1}`),
      ...Array.from({ length: 30 }, (_, i) => `second:1:${i + 1}`),
    ];
    expect(seen).toEqual(expected);
    expect(pages[1]).toMatchObject({ complete: true, next_cursor: null, chapters_searched: 3 });
  });

  it("stops at the chapter limit and goes on into the next novel", async () => {
    for (let i = 0; i < 15; i++) chapter("first", `f${i}`, i, i === 0 ? "lamp" : "dark");
    for (let i = 0; i < 10; i++) chapter("second", `s${i}`, i, i === 9 ? "lamp" : "dark");
    const pages = await allPages({ series_id: "lamps", query: "lamp" });
    expect(pages[0]).toMatchObject({ stopped_because: "chapter_limit", chapters_scanned: 20, chapters_searched: 20, chapters: 25 });
    expect(pages.flatMap((p) => p.matches.map(where))).toEqual(["first:1:1", "second:10:1"]);
  });

  it("refuses foreign, malformed and stale cursors", async () => {
    chapter("first", "f1", 0, Array.from({ length: 60 }, () => "lamp").join("\n"));
    chapter("first", "f2", 1, "lamp");
    const first: Page = await call("search_series", { series_id: "lamps", query: "lamp" });
    expect(first.next_cursor).not.toBeNull();
    const cursor = first.next_cursor;
    expect((await call("search_series", { series_id: "lamps", query: "lamps", cursor })).error).toMatch(/different search/);
    expect((await call("search_series", { series_id: "lamps", query: "lamp", include_archived: true, cursor })).error).toMatch(/different search/);
    expect((await call("search_series", { series_id: "tides", query: "lamp", cursor })).error).toMatch(/different search/);
    expect((await call("search_series", { series_id: "lamps", query: "lamp", cursor: "nonsense" })).error).toMatch(/isn't one search_series gave/);
    // The same series named through one of its novels continues the same search.
    expect((await call("search_series", { novel_id: "second", query: "lamp", cursor })).matches).toHaveLength(11);

    db.raw.prepare("UPDATE chapters SET version = 2 WHERE id = 'f1'").run();
    expect((await call("search_series", { series_id: "lamps", query: "lamp", cursor })).error).toMatch(/saved again/);
    db.raw.prepare("UPDATE chapters SET version = 1 WHERE id = 'f1'").run();
    db.raw.prepare("UPDATE chapters SET position = 5 WHERE id = 'f1'").run();
    expect((await call("search_series", { series_id: "lamps", query: "lamp", cursor })).error).toMatch(/reordered/);
  });

  it("logs no query, ids or manuscript text", async () => {
    lampSeriesText();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await call("search_series", { series_id: "lamps", query: "harbour" });
      await call("get_series_timeline", { novel_id: "first" });
      const lines = log.mock.calls.map((c) => String(c[0])).filter((l) => l.includes("mcp_tool"));
      expect(lines.map((l) => JSON.parse(l).tool)).toEqual(["search_series", "get_series_timeline"]);
      for (const line of lines) expect(line).not.toMatch(/harbour|lamps|first|Lamp/i);
    } finally {
      log.mockRestore();
    }
  });
});

type Event = { scene_id: string; novel_id: string; book: number; chapter: { id: string; number: number } | null; scene: number | null; story_time: string; read_as: string | null };
type Timeline = {
  series: { id: string };
  novels: { novel_id: string }[];
  archived_left_out: number;
  rule: string;
  calendar: Event[];
  day_numbers: { novel_id: string; book: number; events: Event[] }[];
  no_story_time: Event[];
  error?: string;
};

describe("get_series_timeline", () => {
  beforeEach(() => {
    chapter("first", "f1", 0, "");
    chapter("first", "f2", 1, "");
    chapter("first", "fx", 2, "");
    db.raw.prepare("UPDATE chapters SET deleted_at = ? WHERE id = 'fx'").run(ts);
    chapter("second", "s1", 0, "");
    chapter("old", "o1", 0, "");
  });

  const ids = (events: Event[]) => events.map((e) => e.scene_id);

  it("orders calendar dates across novels, breaking ties by book, chapter, then scene", async () => {
    scene("second", "b2-tie", "s1", 0, "14 June 1888");
    scene("first", "b1-ch2", "f2", 0, "14 June 1888");
    scene("first", "b1-ch1-second", "f1", 1, "14 June 1888");
    scene("first", "b1-ch1-first", "f1", 0, "14 June 1888");
    scene("second", "earliest", "s1", 1, "1888-06-13 9pm");
    const t: Timeline = await call("get_series_timeline", { series_id: "lamps" });
    expect(ids(t.calendar)).toEqual(["earliest", "b1-ch1-first", "b1-ch1-second", "b1-ch2", "b2-tie"]);
    expect(t.calendar[0]).toEqual({
      scene_id: "earliest", title: "Scene earliest", summary: "About earliest", pov: "", location: "",
      novel_id: "second", novel_title: "The Harbour", book: 2,
      chapter: { id: "s1", title: "Chapter s1", number: 1 }, scene: 2,
      story_time: "1888-06-13 9pm", read_as: "Wednesday 13 June 1888, 21:00",
    });
    expect(t.rule).toMatch(/never compared across novels/);
  });

  it("keeps day numbers in one list per novel, never merged across novels", async () => {
    scene("first", "b1-day3", "f1", 0, "Day 3");
    scene("first", "b1-day1", "f2", 0, "day one");
    scene("second", "b2-day1", "s1", 0, "Day 1");
    scene("second", "b2-day2", "s1", 1, "Day 2");
    const t: Timeline = await call("get_series_timeline", { series_id: "lamps" });
    expect(t.calendar).toEqual([]);
    expect(t.day_numbers.map((g) => [g.novel_id, g.book, ids(g.events)])).toEqual([
      ["first", 1, ["b1-day1", "b1-day3"]],
      ["second", 2, ["b2-day1", "b2-day2"]],
    ]);
    expect(t.day_numbers[0].events[0]).toMatchObject({ story_time: "day one", read_as: "Day 1" });
  });

  it("lists cards with no time or an unreadable one apart, in reading order, and hides deleted-chapter cards", async () => {
    scene("second", "b2-none", "s1", 0);
    scene("first", "unassigned", null, 0, "");
    scene("first", "b1-unreadable", "f2", 0, "the morning after the storm");
    scene("first", "b1-wrong-weekday", "f1", 0, "Monday 14 June 1888");
    scene("first", "in-deleted", "fx", 0, "14 June 1888");
    const t: Timeline = await call("get_series_timeline", { novel_id: "first" });
    expect(ids(t.no_story_time)).toEqual(["b1-wrong-weekday", "b1-unreadable", "unassigned", "b2-none"]);
    expect(t.no_story_time[1]).toMatchObject({ story_time: "the morning after the storm", read_as: null, chapter: { id: "f2", number: 2 }, scene: 1 });
    expect(t.no_story_time[2]).toMatchObject({ chapter: null, scene: null });
    expect(JSON.stringify(t)).not.toContain("in-deleted");
  });

  it("leaves out archived novels unless asked, never shows soft-deleted ones, and refuses a novel outside any series", async () => {
    scene("old", "archived-card", "o1", 0, "Day 2");
    scene("gone", "gone-card", null, 0, "Day 2");
    const left: Timeline = await call("get_series_timeline", { series_id: "lamps" });
    expect(left.novels.map((n) => n.novel_id)).toEqual(["first", "second"]);
    expect(left.archived_left_out).toBe(1);
    expect(left.day_numbers).toEqual([]);
    const all: Timeline = await call("get_series_timeline", { series_id: "lamps", include_archived: true });
    expect(all.day_numbers.map((g) => [g.novel_id, g.book, ids(g.events)])).toEqual([["old", 3, ["archived-card"]]]);
    expect(JSON.stringify(all)).not.toContain("gone-card");

    expect((await call("get_series_timeline", { novel_id: "alone" })).error).toMatch(/isn't in a series.*get_outline/);
  });

  it("answers an empty series with empty lists", async () => {
    const t: Timeline = await call("get_series_timeline", { series_id: "tides" });
    expect(t).toMatchObject({ series: { id: "tides" }, calendar: [], day_numbers: [], no_story_time: [], archived_left_out: 0 });
  });
});

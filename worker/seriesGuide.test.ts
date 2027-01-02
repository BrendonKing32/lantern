import { beforeEach, describe, expect, it } from "vitest";
import worker, { type Env } from "./index";
import type { BibleEntry, NovelSeriesGuide, Series, SeriesEntry } from "../shared/types";
import { holdNextRead, memoryR2, sqliteD1 } from "./testing/d1";

// The series Story Guide, on the real-SQLite D1 double.

let db: ReturnType<typeof sqliteD1>;
let env: Env;
const ts = "2026-01-01T00:00:00.000Z";

beforeEach(() => {
  db = sqliteD1();
  db.raw.exec("PRAGMA foreign_keys = ON");
  env = { DB: db, BUCKET: memoryR2(), DEV_BYPASS: "true" } as unknown as Env;
  for (const id of ["a", "b", "c"]) {
    db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)").run(id, `Book ${id}`, ts, ts);
    db.raw.prepare("INSERT INTO chapters (id, project_id, title, position, word_count, created_at, updated_at) VALUES (?, ?, 'Chapter', 0, 7, ?, ?)")
      .run(`c-${id}`, id, ts, ts);
  }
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

async function newSeries(title: string): Promise<Series> {
  const list = await ok<Series[]>("/api/series", "POST", { title });
  return list[list.length - 1];
}

const join = (projectId: string, seriesId: string | null) => ok<Series[]>(`/api/projects/${projectId}/series`, "PUT", { series_id: seriesId });
const addEntry = (seriesId: string, entry: { name: string; kind?: string; aliases?: string[]; body?: string }) =>
  ok<SeriesEntry>(`/api/series/${seriesId}/entries`, "POST", entry);
const guideOf = (projectId: string) => ok<NovelSeriesGuide>(`/api/projects/${projectId}/series-guide`);

describe("series Story Guide", () => {
  it("creates, lists, edits and deletes series entries with the novel guide's fields", async () => {
    const s = await newSeries("Lamp cycle");
    const mara = await addEntry(s.id, { name: " Mara [Vell] ", kind: "character", aliases: ["Mara", "mara", "The Keeper|x"], body: "Keeps the lamps." });
    expect(mara).toMatchObject({ series_id: s.id, kind: "character", name: "Mara Vell", aliases: ["Mara", "The Keeperx"], body: "Keeps the lamps." });
    const odd = await addEntry(s.id, { name: "Harbour", kind: "nonsense" });
    expect(odd.kind).toBe("note");

    expect((await ok<SeriesEntry[]>(`/api/series/${s.id}/entries`)).map((e) => e.name)).toEqual(["Harbour", "Mara Vell"]);

    const edited = await ok<SeriesEntry>(`/api/series-entries/${mara.id}`, "PATCH", { body: "Older now.", kind: "place" });
    expect(edited).toMatchObject({ name: "Mara Vell", aliases: ["Mara", "The Keeperx"], body: "Older now.", kind: "place" });

    expect(await ok(`/api/series-entries/${odd.id}`, "DELETE")).toEqual({ ok: true });
    expect((await ok<SeriesEntry[]>(`/api/series/${s.id}/entries`)).map((e) => e.id)).toEqual([mara.id]);
    // A deleted entry is kept out of sight, not erased, and can't be edited.
    expect(db.raw.prepare("SELECT deleted_at IS NOT NULL AS gone FROM series_entries WHERE id = ?").get(odd.id)).toEqual({ gone: 1 });
    expect((await call(`/api/series-entries/${odd.id}`, "PATCH", { body: "x" })).status).toBe(404);
    expect((await call(`/api/series-entries/${odd.id}`, "DELETE")).status).toBe(404);
  });

  it("keeps Born on a series' characters, and gives it to the series' novels", async () => {
    const s = await newSeries("Lamp cycle");
    await join("a", s.id);
    const mara = await ok<SeriesEntry>(`/api/series/${s.id}/entries`, "POST", { name: "Mara", kind: "character", born: "1862" });
    expect(mara.born).toBe("1862");
    expect(await ok<SeriesEntry>(`/api/series-entries/${mara.id}`, "PATCH", { body: "Older now." })).toMatchObject({ born: "1862" });
    expect(await ok<SeriesEntry>(`/api/series-entries/${mara.id}`, "PATCH", { born: "June 1862" })).toMatchObject({ body: "Older now.", born: "June 1862" });
    expect((await guideOf("a")).entries[0].born).toBe("June 1862");
    expect((await call(`/api/series/${s.id}/entries`, "POST", { name: "Harbour", kind: "place", born: "1862" })).status).toBe(400);
    await ok(`/api/series-entries/${mara.id}`, "PATCH", { kind: "thing" });
    expect((await call(`/api/series-entries/${mara.id}`, "PATCH", { born: "1863" })).status).toBe(400);
    expect(await ok<SeriesEntry>(`/api/series-entries/${mara.id}`, "PATCH", { kind: "character" })).toMatchObject({ born: "June 1862" });
  });

  it("rejects a duplicate name or alias within one series guide and says what to do", async () => {
    const s = await newSeries("Lamp cycle");
    const mara = await addEntry(s.id, { name: "Mara Vell", aliases: ["The Keeper"] });
    const tobin = await addEntry(s.id, { name: "Tobin" });

    for (const clash of [{ name: "mara vell" }, { name: "the keeper" }, { name: "Someone", aliases: ["MARA VELL"] }, { name: "Else", aliases: ["The keeper"] }]) {
      const res = await call(`/api/series/${s.id}/entries`, "POST", clash);
      expect(res.status).toBe(409);
      const { error } = await res.json() as { error: string };
      expect(error).toContain("already used by the series entry “Mara Vell”");
      expect(error).toContain("Choose another name");
    }
    // Renames and new aliases are checked too, but an entry may keep its own names.
    expect((await call(`/api/series-entries/${tobin.id}`, "PATCH", { name: "The Keeper" })).status).toBe(409);
    expect((await call(`/api/series-entries/${tobin.id}`, "PATCH", { aliases: ["Mara Vell"] })).status).toBe(409);
    expect((await call(`/api/series-entries/${mara.id}`, "PATCH", { name: "MARA VELL", aliases: ["The Keeper"] })).status).toBe(200);
    // Nothing was changed by the refused edits.
    expect((await ok<SeriesEntry[]>(`/api/series/${s.id}/entries`)).map((e) => [e.name, e.aliases])).toEqual([
      ["MARA VELL", ["The Keeper"]],
      ["Tobin", []],
    ]);

    // Deleting an entry frees its names.
    await ok(`/api/series-entries/${mara.id}`, "DELETE");
    expect((await call(`/api/series/${s.id}/entries`, "POST", { name: "The Keeper" })).status).toBe(201);
  });

  it("keeps a rename that lands while an older notes save is in flight", async () => {
    const s = await newSeries("Lamp cycle");
    const mara = await addEntry(s.id, { name: "New character", kind: "character" });
    // The notes save reads the entry, then waits while the rename lands.
    const held = holdNextRead(db, /FROM series_entries\s+WHERE id = \?/);
    env = { ...env, DB: held.db } as unknown as Env;
    const notes = call(`/api/series-entries/${mara.id}`, "PATCH", { body: "Keeps the lamps." });
    await held.atRead;
    await ok(`/api/series-entries/${mara.id}`, "PATCH", { name: "Mara", aliases: ["the keeper"] });
    held.release();
    const after = await notes;
    expect(after.status).toBe(200);
    expect(await after.json()).toMatchObject({ name: "Mara", aliases: ["the keeper"], body: "Keeps the lamps." });
    expect(await ok<SeriesEntry[]>(`/api/series/${s.id}/entries`)).toEqual([
      expect.objectContaining({ name: "Mara", aliases: ["the keeper"], body: "Keeps the lamps." }),
    ]);
    // The old name is free again, and the new names are taken.
    expect((await call(`/api/series/${s.id}/entries`, "POST", { name: "New character" })).status).toBe(201);
    expect((await call(`/api/series/${s.id}/entries`, "POST", { name: "The Keeper" })).status).toBe(409);
  });

  it("keeps series guides apart from each other and from novel guides", async () => {
    const one = await newSeries("One");
    const two = await newSeries("Two");
    await join("a", one.id);
    await addEntry(one.id, { name: "Mara" });
    // Another series, and a novel inside this one, may use the same name: the novel's hides the series'.
    expect((await call(`/api/series/${two.id}/entries`, "POST", { name: "Mara" })).status).toBe(201);
    const local = await ok<BibleEntry>("/api/projects/a/bible", "POST", { name: "Mara", body: "Book one's Mara" });
    expect(local.project_id).toBe("a");
    // And a series entry may be added after a novel entry of that name exists.
    await ok<BibleEntry>("/api/projects/a/bible", "POST", { name: "Harbour" });
    expect((await call(`/api/series/${one.id}/entries`, "POST", { name: "Harbour" })).status).toBe(201);

    // Neither guide was merged into or written over the other.
    expect((await ok<BibleEntry[]>("/api/projects/a/bible")).map((e) => e.name)).toEqual(["Harbour", "Mara"]);
    expect((await ok<SeriesEntry[]>(`/api/series/${one.id}/entries`)).map((e) => e.name)).toEqual(["Harbour", "Mara"]);
    expect((await ok<SeriesEntry[]>(`/api/series/${two.id}/entries`)).map((e) => e.name)).toEqual(["Mara"]);
  });

  it("gives a novel the guide of whichever series it is in now", async () => {
    const one = await newSeries("One");
    const two = await newSeries("Two");
    await addEntry(one.id, { name: "Mara" });
    await addEntry(two.id, { name: "Tobin" });
    const before = db.raw.prepare("SELECT title, version, word_count, updated_at FROM chapters WHERE project_id = 'a'").get();

    expect(await guideOf("a")).toEqual({ series: null, entries: [] });
    await join("a", one.id);
    let guide = await guideOf("a");
    expect(guide.series).toEqual({ id: one.id, title: "One" });
    expect(guide.entries.map((e) => e.name)).toEqual(["Mara"]);

    await join("a", two.id);
    guide = await guideOf("a");
    expect(guide.series?.title).toBe("Two");
    expect(guide.entries.map((e) => e.name)).toEqual(["Tobin"]);

    await join("a", null);
    expect(await guideOf("a")).toEqual({ series: null, entries: [] });
    // Moving never touches the novel's chapters.
    expect(db.raw.prepare("SELECT title, version, word_count, updated_at FROM chapters WHERE project_id = 'a'").get()).toEqual(before);

    // Deleted series entries drop out of the novel's guide.
    await join("a", one.id);
    const tobin = await addEntry(one.id, { name: "Tobin" });
    await ok(`/api/series-entries/${tobin.id}`, "DELETE");
    expect((await guideOf("a")).entries.map((e) => e.name)).toEqual(["Mara"]);

    // Removing the series removes its entries; the novel falls back to its own guide alone.
    await ok(`/api/series/${one.id}`, "DELETE");
    expect(await guideOf("a")).toEqual({ series: null, entries: [] });
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM series_entries WHERE series_id = ?").get(one.id)).toEqual({ n: 0 });
  });

  it("refuses unknown series, entries and deleted novels", async () => {
    expect((await call("/api/series/nope/entries")).status).toBe(404);
    expect((await call("/api/series/nope/entries", "POST", { name: "Mara" })).status).toBe(404);
    expect((await call("/api/series-entries/nope", "PATCH", { name: "Mara" })).status).toBe(404);
    expect((await call("/api/projects/nope/series-guide")).status).toBe(404);

    const s = await newSeries("One");
    expect((await call(`/api/series/${s.id}/entries`, "POST", { name: "  " })).status).toBe(400);
    await join("b", s.id);
    db.raw.prepare("UPDATE projects SET deleted_at = ? WHERE id = 'b'").run(ts);
    expect((await call("/api/projects/b/series-guide")).status).toBe(404);
  });

  it("keeps series entries out of review links and word counts", async () => {
    const s = await newSeries("One");
    await join("a", s.id);
    await addEntry(s.id, { name: "Secret Sister", body: "She was never in the first book." });
    const link = await ok<{ token: string }>("/api/projects/a/shares", "POST", { label: "Reader" });
    const shared = await (await call(`/api/share/${link.token}`)).text();
    expect(shared).not.toContain("Secret Sister");
    expect(shared).not.toContain("never in the first book");
    // No public route reaches the series guide.
    expect((await call(`/api/share/${link.token}/series-guide`)).status).toBe(404);

    const novels = await ok<{ id: string; word_count: number }[]>("/api/projects");
    expect(novels.find((p) => p.id === "a")?.word_count).toBe(7);
  });
});

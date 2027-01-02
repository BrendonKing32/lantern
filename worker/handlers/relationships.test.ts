import { beforeEach, describe, expect, it } from "vitest";
import { MAX_ENTRY_RELATIONSHIPS, MAX_RELATIONSHIP_LABEL_CHARS } from "../../shared/relationships";
import type { EntryRelationship } from "../../shared/types";
import * as schema from "../../src/schemas";
import worker, { type Env } from "../index";
import { memoryR2, sqliteD1 } from "../testing/d1";

let db: ReturnType<typeof sqliteD1>;
let env: Env;
const ts = "2026-01-01T00:00:00.000Z";

/** Novel p (Mara, Tom, House) is in series s (The Sea, The Crown); q (Else) is in none; series z has Zed. */
beforeEach(() => {
  db = sqliteD1();
  env = { DB: db, BUCKET: memoryR2(), ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
  db.raw.exec(`
    PRAGMA foreign_keys = ON;
    INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p', 'Book', '${ts}', '${ts}'), ('q', 'Other', '${ts}', '${ts}');
    INSERT INTO bible_entries (id, project_id, kind, name, created_at, updated_at) VALUES
      ('mara', 'p', 'character', 'Mara', '${ts}', '${ts}'), ('tom', 'p', 'character', 'Tom', '${ts}', '${ts}'),
      ('house', 'p', 'place', 'House', '${ts}', '${ts}'), ('else', 'q', 'character', 'Else', '${ts}', '${ts}');
    INSERT INTO series (id, title, position, created_at, updated_at) VALUES ('s', 'Saga', 0, '${ts}', '${ts}'), ('z', 'Zone', 1, '${ts}', '${ts}');
    INSERT INTO series_books (project_id, series_id, position, added_at) VALUES ('p', 's', 0, '${ts}');
    INSERT INTO series_entries (id, series_id, kind, name, created_at, updated_at) VALUES
      ('sea', 's', 'place', 'The Sea', '${ts}', '${ts}'), ('crown', 's', 'thing', 'The Crown', '${ts}', '${ts}'), ('zed', 'z', 'character', 'Zed', '${ts}', '${ts}');
  `);
});

const call = (method: string, path: string, input?: unknown) => worker.fetch(new Request(`https://lantern.test${path}`, {
  method,
  headers: input === undefined ? {} : { "content-type": "application/json" },
  body: input === undefined ? undefined : JSON.stringify(input),
}), env);
const ok = async <T>(res: Promise<Response>): Promise<T> => {
  const answer = await res;
  const text = await answer.text();
  expect(answer.ok, text).toBe(true);
  return JSON.parse(text) as T;
};
const post = (from: unknown, to: unknown, label: unknown = "sister of", backLabel?: unknown, project = "p") =>
  call("POST", `/api/projects/${project}/relationships`, { from, to, label, backLabel });
const relate = (from: string, to: string, label?: string, backLabel?: string) => ok<EntryRelationship>(post(from, to, label, backLabel));
const list = (project = "p") => ok<EntryRelationship[]>(call("GET", `/api/projects/${project}/relationships`));
const ids = async (project?: string) => (await list(project)).map((r) => r.id);
const refused = async (res: Promise<Response>, status: number, says?: string) => {
  const answer = await res;
  expect(answer.status).toBe(status);
  if (says) expect((await answer.json() as { error: string }).error).toContain(says);
};
const stored = () => (db.raw.prepare("SELECT COUNT(*) AS n FROM entry_relationships").get() as { n: number }).n;
/** Fill an entry's relationships to `n`, each to the House. */
const fill = (n: number) => {
  const add = db.raw.prepare("INSERT INTO entry_relationships (id, project_id, from_id, to_entry_id, label, created_at, updated_at) VALUES (?, 'p', 'mara', 'house', ?, ?, ?)");
  for (let i = 0; i < n; i++) add.run(`r${i}`, `label ${i}`, ts, ts);
};

describe("a novel's relationships", () => {
  it("joins two of its entries, or one to its series', and lists them in the order they were made", async () => {
    expect(await list()).toEqual([]);
    const sister = await relate("mara", "tom", "  sister of ", " brother of ");
    expect(sister).toEqual({ id: sister.id, owner: "novel", from: "mara", to: "tom", label: "sister of", back_label: "brother of", from_chapter_id: null, until_chapter_id: null });
    const sea = await relate("tom", "sea", "afraid of");
    expect(sea).toMatchObject({ owner: "novel", from: "tom", to: "sea", back_label: "" });
    expect(await list()).toEqual([sister, sea]);
    expect((await list()).map((r) => schema.entryRelationship(r, "relationship"))).toEqual([sister, sea]);
    expect(await list("q")).toEqual([]);
    expect(db.raw.prepare("SELECT to_entry_id, to_series_entry_id FROM entry_relationships ORDER BY rowid").all()).toEqual([
      { to_entry_id: "tom", to_series_entry_id: null }, { to_entry_id: null, to_series_entry_id: "sea" },
    ]);
  });

  it("refuses missing, long, malformed or many-line words", async () => {
    for (const label of [undefined, null, "", "  ", 5, "a\nb", "a\r\nb", "a\u2028b", "x".repeat(MAX_RELATIONSHIP_LABEL_CHARS + 1)]) {
      expect((await call("POST", "/api/projects/p/relationships", { from: "mara", to: "tom", label })).status, JSON.stringify(label)).toBe(400);
    }
    for (const back of [null, 5, "a\nb", "x".repeat(MAX_RELATIONSHIP_LABEL_CHARS + 1)]) await refused(post("mara", "tom", "sister of", back), 400);
    for (const input of [null, [], {}, { from: "mara", label: "x" }, { from: 1, to: "tom", label: "x" }]) {
      expect((await call("POST", "/api/projects/p/relationships", input)).status, JSON.stringify(input)).toBe(400);
    }
    expect(stored()).toBe(0);
    await relate("mara", "tom", "x".repeat(MAX_RELATIONSHIP_LABEL_CHARS), "y".repeat(MAX_RELATIONSHIP_LABEL_CHARS));
  });

  it("refuses an entry with itself, a series entry as the first, and entries of another guide", async () => {
    await refused(post("mara", "mara"), 400, "itself");
    await refused(post("sea", "mara"), 400, "its own entries");
    await refused(post("sea", "crown"), 400, "its own entries");
    for (const [from, to] of [["mara", "else"], ["else", "mara"], ["mara", "zed"], ["mara", "missing"], ["missing", "tom"]]) await refused(post(from, to), 404);
    await refused(post("else", "sea", "near", "", "q"), 404);
    await refused(post("mara", "tom", "near", "", "missing"), 404);
    db.raw.exec(`UPDATE bible_entries SET deleted_at = '${ts}' WHERE id = 'tom'; UPDATE series_entries SET deleted_at = '${ts}' WHERE id = 'sea'`);
    for (const [from, to] of [["mara", "tom"], ["tom", "mara"], ["mara", "sea"]]) await refused(post(from, to), 404);
    db.raw.exec(`UPDATE projects SET deleted_at = '${ts}' WHERE id = 'p'`);
    await refused(post("mara", "house"), 404);
    await refused(call("GET", "/api/projects/p/relationships"), 404);
    expect(stored()).toBe(0);
  });

  it("keeps one of each first label in a direction, whatever its case", async () => {
    await relate("mara", "tom", "sister of", "brother of");
    await refused(post("mara", "tom", "Sister Of"), 409, "already have");
    await relate("mara", "tom", "employer of");
    await relate("tom", "mara", "sister of");
    const [first, second] = await list();
    await refused(call("PATCH", `/api/relationships/${second.id}`, { label: "SISTER OF" }), 409);
    expect(await ok(call("PATCH", `/api/relationships/${first.id}`, { label: "Sister of" }))).toMatchObject({ label: "Sister of", back_label: "brother of" });
    const results = await Promise.all([post("mara", "house", "lives at"), post("mara", "house", "Lives at")]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
  });

  it("holds 100 for an entry, at either end, counting only those that can be seen", async () => {
    fill(MAX_ENTRY_RELATIONSHIPS - 1);
    const results = await Promise.all([post("mara", "tom", "one"), post("mara", "tom", "two")]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    await refused(post("tom", "mara", "three"), 409, "“Mara” has 100 relationships");
    await relate("tom", "sea");
    db.raw.exec(`UPDATE bible_entries SET deleted_at = '${ts}' WHERE id = 'house'`);
    await relate("tom", "mara", "three");
  });

  it("changes either label, and leaves the entries as they are", async () => {
    const r = await relate("mara", "tom", "sister of", "brother of");
    expect(await ok(call("PATCH", `/api/relationships/${r.id}`, { label: " twin of " }))).toEqual({ ...r, label: "twin of" });
    expect(await ok(call("PATCH", `/api/relationships/${r.id}`, { backLabel: "" }))).toEqual({ ...r, label: "twin of", back_label: "" });
    for (const input of [{}, null, { label: "" }, { label: 1 }, { backLabel: null }, { to: "house" }]) {
      expect((await call("PATCH", `/api/relationships/${r.id}`, input)).status, JSON.stringify(input)).toBe(400);
    }
    await refused(call("PATCH", "/api/relationships/missing", { label: "x" }), 404);
  });

  it("removes one, once", async () => {
    const r = await relate("mara", "tom");
    const kept = await relate("mara", "house", "lives at");
    expect(await ok(call("DELETE", `/api/relationships/${r.id}`))).toEqual({ ok: true });
    await refused(call("DELETE", `/api/relationships/${r.id}`), 404);
    expect(await list()).toEqual([kept]);
  });

  it("is out of sight and reach while either end is deleted, and back when it's restored", async () => {
    const own = await relate("mara", "tom");
    const far = await relate("house", "sea", "beside");
    for (const [table, id, r, other] of [["bible_entries", "tom", own, far], ["bible_entries", "mara", own, far], ["bible_entries", "house", far, own], ["series_entries", "sea", far, own]] as const) {
      await ok(call("DELETE", table === "bible_entries" ? `/api/bible/${id}` : `/api/series-entries/${id}`));
      expect(await ids(), id).toEqual([other.id]);
      await refused(call("PATCH", `/api/relationships/${r.id}`, { label: "x" }), 404);
      await refused(call("DELETE", `/api/relationships/${r.id}`), 404);
      db.raw.prepare(`UPDATE ${table} SET deleted_at = NULL WHERE id = ?`).run(id);
      expect(await ids(), id).toEqual([own.id, far.id]);
    }
    db.raw.exec(`UPDATE projects SET deleted_at = '${ts}' WHERE id = 'p'`);
    await refused(call("PATCH", `/api/relationships/${own.id}`, { label: "x" }), 404);
    await refused(call("DELETE", `/api/relationships/${own.id}`), 404);
  });

  it("hides those to series entries while the novel is out of the series, and removes them with the series", async () => {
    const own = await relate("mara", "tom");
    const far = await relate("mara", "sea", "afraid of");
    const move = (series_id: string | null) => ok(call("PUT", "/api/projects/p/series", { series_id }));
    for (const elsewhere of [null, "z"]) {
      await move(elsewhere);
      expect(await ids()).toEqual([own.id]);
      await refused(call("PATCH", `/api/relationships/${far.id}`, { label: "x" }), 404);
      await refused(post("mara", "sea", "near"), 404);
      await move("s");
      expect(await list()).toEqual([own, far]);
    }
    // Another novel in the series doesn't see it.
    await ok(call("PUT", "/api/projects/q/series", { series_id: "s" }));
    expect(await list("q")).toEqual([]);
    await ok(call("DELETE", "/api/series/s"));
    expect(await list()).toEqual([own]);
    expect(stored()).toBe(1);
  });
});

describe("the chapters a relationship holds in", () => {
  beforeEach(() => db.raw.exec(`INSERT INTO chapters (id, project_id, title, position, created_at, updated_at) VALUES
    ('one', 'p', 'One', 0, '${ts}', '${ts}'), ('two', 'p', 'Two', 1, '${ts}', '${ts}'), ('three', 'p', 'Three', 2, '${ts}', '${ts}'),
    ('other', 'q', 'Other', 0, '${ts}', '${ts}')`));
  const wed = (fromChapterId?: unknown, untilChapterId?: unknown) =>
    call("POST", "/api/projects/p/relationships", { from: "mara", to: "tom", label: "married to", fromChapterId, untilChapterId });
  const change = (id: string, input: object) => call("PATCH", `/api/relationships/${id}`, input);
  const BACKWARDS = "would end before it starts";

  it("are kept when given, on either side or both, and can be one chapter", async () => {
    const r = await ok<EntryRelationship>(wed("one", "three"));
    expect(r).toMatchObject({ from_chapter_id: "one", until_chapter_id: "three" });
    expect(await ok(change(r.id, { fromChapterId: "three" }))).toEqual({ ...r, from_chapter_id: "three" });
    expect(await ok(change(r.id, { untilChapterId: null }))).toEqual({ ...r, from_chapter_id: "three", until_chapter_id: null });
    expect(await ok(change(r.id, { fromChapterId: null, untilChapterId: "one" }))).toEqual({ ...r, from_chapter_id: null, until_chapter_id: "one" });
    expect(await ok(change(r.id, { label: "wife of" }))).toEqual({ ...r, label: "wife of", from_chapter_id: null, until_chapter_id: "one" });
    expect(await list()).toEqual([{ ...r, label: "wife of", from_chapter_id: null, until_chapter_id: "one" }]);
    // To an entry of the series too, as that relationship is the novel's.
    expect(await ok(call("POST", "/api/projects/p/relationships", { from: "mara", to: "sea", label: "fears", fromChapterId: "two" })))
      .toMatchObject({ from_chapter_id: "two", until_chapter_id: null });
  });

  it("must be live chapters of the same novel", async () => {
    const r = await relate("mara", "house", "lives at");
    db.raw.exec(`UPDATE chapters SET deleted_at = '${ts}' WHERE id = 'two'`);
    for (const id of ["other", "missing", "two"]) {
      await refused(wed(id), 404, "isn't in this novel");
      await refused(wed("one", id), 404, "isn't in this novel");
      await refused(change(r.id, { fromChapterId: id }), 404, "isn't in this novel");
      await refused(change(r.id, { untilChapterId: id }), 404, "isn't in this novel");
    }
    for (const id of ["", 5, {}]) {
      await refused(wed(id), 400);
      await refused(change(r.id, { untilChapterId: id }), 400);
    }
    expect(await list()).toEqual([r]);
  });

  it("can't end before they start, whichever side is changed", async () => {
    await refused(wed("two", "one"), 400, BACKWARDS);
    const r = await ok<EntryRelationship>(wed("two", "two"));
    await refused(change(r.id, { fromChapterId: "three" }), 400, BACKWARDS);
    await refused(change(r.id, { untilChapterId: "one" }), 400, BACKWARDS);
    await refused(change(r.id, { fromChapterId: "three", untilChapterId: "one" }), 400, BACKWARDS);
    expect(await list()).toEqual([r]);
    expect(await ok(change(r.id, { fromChapterId: "one", untilChapterId: "three" }))).toMatchObject({ from_chapter_id: "one", until_chapter_id: "three" });
  });

  it("are checked again as they're saved", async () => {
    const { id } = await relate("mara", "house", "lives at");
    /** Do `meanwhile` after the checks, just before the statement that saves. */
    const race = async (work: () => Promise<Response>, meanwhile: string) => {
      const { prepare } = db;
      db.prepare = (sql) => {
        if (/^(INSERT INTO|UPDATE) entry_relationships/.test(sql)) db.raw.exec(meanwhile);
        return prepare(sql);
      };
      try { return await work(); } finally { db.prepare = prepare; }
    };
    const [swap, back] = [2, 0].map((n) => `UPDATE chapters SET position = ${n} WHERE id = 'one'; UPDATE chapters SET position = ${2 - n} WHERE id = 'three'`);
    await refused(race(() => wed("one", "three"), swap), 400, BACKWARDS);
    db.raw.exec(back);
    await refused(race(() => change(id, { fromChapterId: "one", untilChapterId: "three" }), swap), 400, BACKWARDS);
    db.raw.exec(back);
    const bin = (at: string) => `UPDATE chapters SET deleted_at = ${at} WHERE id = 'two'`;
    await refused(race(() => wed("two"), bin(`'${ts}'`)), 404);
    db.raw.exec(bin("NULL"));
    await refused(race(() => change(id, { untilChapterId: "two" }), bin(`'${ts}'`)), 404);
    expect(await list()).toMatchObject([{ id, from_chapter_id: null, until_chapter_id: null }]);
  });

  it("stay when their chapter is deleted, don't get in the way, and come back with it", async () => {
    const r = await ok<EntryRelationship>(wed("two", "three"));
    await ok(call("DELETE", "/api/chapters/two"));
    expect(await list()).toEqual([r]);
    expect(await ok(change(r.id, { label: "wife of" }))).toMatchObject({ from_chapter_id: "two", until_chapter_id: "three" });
    // A deleted start has no place to be after.
    expect(await ok(change(r.id, { untilChapterId: "one" }))).toMatchObject({ from_chapter_id: "two", until_chapter_id: "one" });
    await ok(change(r.id, { untilChapterId: "three" }));
    await ok(call("POST", "/api/chapters/two/restore"));
    expect(await list()).toEqual([{ ...r, label: "wife of" }]);
  });

  it("can be left the other way round by moving chapters, and its words still change", async () => {
    const r = await ok<EntryRelationship>(wed("one", "two"));
    db.raw.exec("UPDATE chapters SET position = 5 WHERE id = 'one'");
    expect(await list()).toEqual([r]);
    expect(await ok(change(r.id, { label: "wife of" }))).toEqual({ ...r, label: "wife of" });
    expect(await ok(change(r.id, { untilChapterId: null }))).toMatchObject({ from_chapter_id: "one", until_chapter_id: null });
  });

  it("are only for a novel's own", async () => {
    const add = (input: object) => call("POST", "/api/series/s/relationships", { from: "sea", to: "crown", label: "hides", ...input });
    await refused(add({ fromChapterId: "one" }), 400, "always holds");
    const r = await ok<EntryRelationship>(add({ fromChapterId: null }));
    await refused(call("PATCH", `/api/series-relationships/${r.id}`, { untilChapterId: "one" }), 400, "always holds");
    await refused(call("PATCH", `/api/series-relationships/${r.id}`, { untilChapterId: null }), 400);
    expect(await list()).toEqual([{ ...r, from_chapter_id: null, until_chapter_id: null }]);
  });
});

describe("a series' relationships", () => {
  const add = (from: unknown, to: unknown, label: unknown = "near", backLabel?: unknown, series = "s") =>
    call("POST", `/api/series/${series}/relationships`, { from, to, label, backLabel });
  const made = (from: string, to: string, label?: string, backLabel?: string) => ok<EntryRelationship>(add(from, to, label, backLabel));
  const inSeries = (series = "s") => ok<EntryRelationship[]>(call("GET", `/api/series/${series}/relationships`));
  const kept = () => (db.raw.prepare("SELECT COUNT(*) AS n FROM series_entry_relationships").get() as { n: number }).n;
  const join = (project: string, series_id: string | null) => ok(call("PUT", `/api/projects/${project}/series`, { series_id }));
  /** Fill the Sea's relationships to `n`, each to the Crown. */
  const fillSeries = (n: number) => {
    const row = db.raw.prepare("INSERT INTO series_entry_relationships (id, series_id, from_id, to_id, label, created_at, updated_at) VALUES (?, 's', 'sea', 'crown', ?, ?, ?)");
    for (let i = 0; i < n; i++) row.run(`s${i}`, `label ${i}`, ts, ts);
  };

  it("joins two of its entries, and every novel in it lists them after its own", async () => {
    expect(await inSeries()).toEqual([]);
    const hides = await made("sea", "crown", "  hides ", " lost in ");
    expect(hides).toEqual({ id: hides.id, owner: "series", from: "sea", to: "crown", label: "hides", back_label: "lost in", from_chapter_id: null, until_chapter_id: null });
    const under = await made("crown", "sea", "under");
    const own = await relate("mara", "sea", "afraid of");
    expect(await inSeries()).toEqual([hides, under]);
    expect((await inSeries()).map((r) => schema.entryRelationship(r, "relationship"))).toEqual([hides, under]);
    expect(await list()).toEqual([own, hides, under]);
    expect(await list("q")).toEqual([]);
    await join("q", "s");
    expect(await list("q")).toEqual([hides, under]);
    await join("q", "z");
    expect(await list("q")).toEqual([]);
    expect(await inSeries("z")).toEqual([]);
  });

  it("refuses missing, long, malformed or many-line words", async () => {
    for (const label of [null, "", "  ", 5, "a\nb", "x".repeat(MAX_RELATIONSHIP_LABEL_CHARS + 1)]) await refused(add("sea", "crown", label), 400);
    for (const back of [null, 5, "a\nb", "x".repeat(MAX_RELATIONSHIP_LABEL_CHARS + 1)]) await refused(add("sea", "crown", "near", back), 400);
    for (const input of [null, [], {}, { from: "sea", label: "x" }, { from: 1, to: "crown", label: "x" }]) {
      expect((await call("POST", "/api/series/s/relationships", input)).status, JSON.stringify(input)).toBe(400);
    }
    expect(kept()).toBe(0);
  });

  it("refuses an entry with itself, a novel's entry, another series' entry, a deleted one and a missing series", async () => {
    await refused(add("sea", "sea"), 400, "itself");
    for (const [from, to] of [["mara", "sea"], ["sea", "mara"], ["mara", "tom"], ["sea", "zed"], ["zed", "sea"], ["sea", "missing"]]) {
      await refused(add(from, to), 404, "isn't in this series' Story Guide");
    }
    await refused(add("sea", "crown", "near", "", "z"), 404);
    await refused(add("sea", "crown", "near", "", "missing"), 404, "series wasn't found");
    await refused(call("GET", "/api/series/missing/relationships"), 404);
    db.raw.exec(`UPDATE series_entries SET deleted_at = '${ts}' WHERE id = 'sea'`);
    await refused(add("sea", "crown"), 404);
    await refused(add("crown", "sea"), 404);
    expect(kept()).toBe(0);
  });

  it("keeps one of each first label in a direction, whatever its case", async () => {
    const first = await made("sea", "crown", "hides", "lost in");
    await refused(add("sea", "crown", "Hides"), 409, "already have");
    const second = await made("sea", "crown", "guards");
    await made("crown", "sea", "hides");
    await refused(call("PATCH", `/api/series-relationships/${second.id}`, { label: "HIDES" }), 409);
    expect(await ok(call("PATCH", `/api/series-relationships/${first.id}`, { label: "Hides" }))).toEqual({ ...first, label: "Hides" });
    const results = await Promise.all([add("sea", "crown", "holds"), add("sea", "crown", "Holds")]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
  });

  it("holds 100 for an entry, counted apart from what a novel says about it", async () => {
    fillSeries(MAX_ENTRY_RELATIONSHIPS - 1);
    // The novel's don't count toward the series', nor the series' toward the novel's.
    await relate("mara", "sea", "afraid of");
    const results = await Promise.all([add("crown", "sea", "one"), add("crown", "sea", "two")]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    await refused(add("crown", "sea", "three"), 409, "has 100 relationships");
    await relate("tom", "sea", "afraid of");
  });

  it("is changed and removed through the series, not a novel", async () => {
    const r = await made("sea", "crown", "hides", "lost in");
    const own = await relate("mara", "tom");
    await refused(call("PATCH", `/api/relationships/${r.id}`, { label: "x" }), 404);
    await refused(call("DELETE", `/api/relationships/${r.id}`), 404);
    await refused(call("PATCH", `/api/series-relationships/${own.id}`, { label: "x" }), 404);
    await refused(call("DELETE", `/api/series-relationships/${own.id}`), 404);
    expect(await ok(call("PATCH", `/api/series-relationships/${r.id}`, { backLabel: "" }))).toEqual({ ...r, back_label: "" });
    for (const input of [{}, null, { label: "" }, { backLabel: null }, { to: "zed" }]) {
      expect((await call("PATCH", `/api/series-relationships/${r.id}`, input)).status, JSON.stringify(input)).toBe(400);
    }
    expect(await ok(call("DELETE", `/api/series-relationships/${r.id}`))).toEqual({ ok: true });
    await refused(call("DELETE", `/api/series-relationships/${r.id}`), 404, "Reload the series guide");
    expect(await list()).toEqual([own]);
  });

  it("is out of sight and reach while either end is deleted, and back when it's restored", async () => {
    const r = await made("sea", "crown");
    for (const id of ["sea", "crown"]) {
      await ok(call("DELETE", `/api/series-entries/${id}`));
      expect(await inSeries(), id).toEqual([]);
      expect(await list(), id).toEqual([]);
      await refused(call("PATCH", `/api/series-relationships/${r.id}`, { label: "x" }), 404);
      await refused(call("DELETE", `/api/series-relationships/${r.id}`), 404);
      db.raw.prepare("UPDATE series_entries SET deleted_at = NULL WHERE id = ?").run(id);
      expect(await inSeries(), id).toEqual([r]);
      expect(await list(), id).toEqual([r]);
    }
  });

  it("goes with its series, as do the novels' relationships to its entries", async () => {
    await made("sea", "crown");
    await relate("mara", "sea", "afraid of");
    const own = await relate("mara", "tom");
    await ok(call("DELETE", "/api/series/s"));
    expect(kept()).toBe(0);
    expect(stored()).toBe(1);
    expect(await list()).toEqual([own]);
    await refused(call("GET", "/api/series/s/relationships"), 404);
  });
});

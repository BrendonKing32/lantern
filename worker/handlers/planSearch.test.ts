import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_CUT_CHARS, MAX_CUTS } from "../../shared/cuts";
import { PLAN_KINDS, type PlanKind, type PlanMatch, type PlanSearch } from "../../shared/types";
import { planSearch } from "../../src/schemas";
import worker, { type Env } from "../index";
import { memoryR2, sqliteD1 } from "../testing/d1";
import { searchPlan } from "./planSearch";

const TS = "2026-01-01T00:00:00.000Z";
const GONE = "2026-02-01T00:00:00.000Z";
const ME = "dev@localhost";
let db: ReturnType<typeof sqliteD1>;
let bucket: ReturnType<typeof memoryR2>;
let env: Env;

/** Adds a row, filling in the dates every table needs. */
function add(table: string, row: Record<string, string | number | null>) {
  const columns = new Set((db.raw.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name));
  const full: Record<string, string | number | null> = { ...row };
  for (const name of ["created_at", "updated_at"]) if (columns.has(name)) full[name] ??= TS;
  const names = Object.keys(full);
  db.raw.prepare(`INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`).run(...Object.values(full));
}
const addScene = (id: string, row: Record<string, string | number | null> = {}) =>
  add("scenes", { id, project_id: "p", chapter_id: null, title: "Card", position: 0, ...row });
const addNote = (id: string, row: Record<string, string | null> = {}) =>
  add("margin_notes", { id, project_id: "p", chapter_id: "c", quote: "words", prefix: "", suffix: "", body: "Note", ...row });
const addEntry = (id: string, row: Record<string, string | null> = {}) =>
  add("bible_entries", { id, project_id: "p", kind: "character", name: id, ...row });
const addSeriesEntry = (id: string, row: Record<string, string | null> = {}) =>
  add("series_entries", { id, series_id: "s", kind: "place", name: id, ...row });
const addCut = (id: string, row: Record<string, string | null> = {}) =>
  add("cuts", { id, project_id: "p", chapter_id: "c", chapter_title: "As cut", body: "Cut", word_count: 1, ...row });
const addTask = (id: string, row: Record<string, string | null> = {}) => add("project_tasks", { id, project_id: "p", title: "Task", ...row });
const addThread = (id: string, row: Record<string, string | number> = {}) =>
  add("plot_threads", { id, project_id: "p", name: id, position: 0, ...row });
const addComment = (id: string, row: Record<string, string | null> = {}) =>
  add("share_comments", { id, share_id: "mine", chapter_id: "c", body: "Comment", ...row });
function addLetter(id: string, text: string | null, row: Record<string, string | number | null> = {}) {
  add("letters", { id, project_id: "p", kind: "query", name: "Letter", position: 0, ...row });
  if (text !== null) bucket.objects.set(`projects/${row.project_id ?? "p"}/letters/${id}.md`, text);
}

beforeEach(() => {
  db = sqliteD1();
  bucket = memoryR2();
  env = { DB: db, BUCKET: bucket, ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
  db.raw.exec("PRAGMA foreign_keys = ON");
  for (const id of ["p", "q"]) add("projects", { id, title: id });
  for (const [id, project, position, deleted] of [["c", "p", 1, null], ["c0", "p", 0, null], ["cx", "p", 2, GONE], ["d", "q", 0, null]] as const) {
    add("chapters", { id, project_id: project, title: `Chapter ${id}`, position, deleted_at: deleted });
  }
  add("series", { id: "s", title: "Saga", position: 0 });
  add("series", { id: "s2", title: "Other saga", position: 1 });
  add("series_books", { project_id: "p", series_id: "s", position: 0, added_at: TS });
  add("series_books", { project_id: "q", series_id: "s2", position: 0, added_at: TS });
  for (const [id, project, owner] of [["mine", "p", ME], ["theirs", "p", "someone@else"], ["elsewhere", "q", ME]]) {
    add("project_shares", { id, project_id: project, owner_email: owner, token_hash: id });
  }
});

afterEach(() => vi.restoreAllMocks());

const request = (query: Record<string, string>, project = "p") =>
  worker.fetch(new Request(`https://lantern.test/api/projects/${project}/search?${new URLSearchParams(query)}`), env);
async function search(q: string, more: Record<string, string> = {}): Promise<PlanSearch> {
  const res = await request({ q, ...more });
  expect(res.status).toBe(200);
  return planSearch(await res.json(), "");
}
const ids = (found: PlanSearch, kind?: PlanKind) => found.results.filter((r) => !kind || r.kind === kind).map((r) => r.id);

describe("each group and field", () => {
  const rel = (extra: Record<string, string>) => {
    addEntry("e1", { name: "Mara" });
    addEntry("e2", { name: "Tom" });
    add("entry_relationships", { id: "r", project_id: "p", from_id: "e1", to_entry_id: "e2", label: "x", ...extra });
  };
  const cases: [PlanKind, string, () => void, Partial<PlanMatch>][] = [
    ["synopsis", "synopsis", () => db.raw.exec("UPDATE chapters SET synopsis = 'The brass key' WHERE id = 'c'"), { id: "c", title: "Chapter c" }],
    ["scene", "title", () => addScene("x", { title: "The brass key" }), { title: "The brass key" }],
    ...(["summary", "pov", "characters", "location", "story_time"] as const).map((field): [PlanKind, string, () => void, Partial<PlanMatch>] =>
      ["scene", field, () => addScene("x", { [field]: "The brass key", chapter_id: "c" }), { title: "Card" }]),
    ["note", "body", () => addNote("x", { body: "The brass key" }), { title: "Chapter c", chapter_id: "c" }],
    ["note", "quote", () => addNote("x", { quote: "The brass key", resolved_at: TS }), { title: "Chapter c", chapter_id: "c", done: true }],
    ["note", "body", () => addNote("x", { body: "The brass key", author: "reader", share_id: "mine" }), { title: "Chapter c", chapter_id: "c" }],
    ["feedback", "body", () => addComment("x", { body: "The brass key" }), { title: "Chapter c", chapter_id: "c" }],
    ["feedback", "body", () => addComment("x", { body: "The brass key", resolved_at: TS }), { title: "Chapter c", chapter_id: "c", done: true }],
    ["entry", "name", () => addEntry("x", { name: "The brass key" }), { title: "The brass key" }],
    ["entry", "aliases", () => addEntry("x", { aliases: '["Opener","The brass key"]' }), { title: "x" }],
    ["entry", "body", () => addEntry("x", { body: "The brass key" }), { title: "x" }],
    ["series_entry", "name", () => addSeriesEntry("x", { name: "The brass key" }), { title: "The brass key" }],
    ["series_entry", "aliases", () => addSeriesEntry("x", { aliases: '["The brass key"]' }), { title: "x" }],
    ["series_entry", "body", () => addSeriesEntry("x", { body: "The brass key" }), { title: "x" }],
    ["relationship", "label", () => rel({ label: "The brass key" }), { id: "r", title: "Mara and Tom" }],
    ["relationship", "back_label", () => rel({ back_label: "The brass key" }), { id: "r", title: "Mara and Tom" }],
    ["thread", "name", () => addThread("x", { name: "The brass key" }), { title: "The brass key" }],
    ["thread", "note", () => addThread("x", { note: "The brass key" }), { title: "x" }],
    ["cut", "body", () => addCut("x", { body: "The brass key" }), { title: "As cut", chapter_id: "c" }],
    ["cut", "note", () => addCut("x", { note: "The brass key", put_back_at: TS }), { title: "As cut", chapter_id: "c" }],
    ["cut", "chapter_title", () => addCut("x", { chapter_title: "The brass key" }), { title: "The brass key", chapter_id: "c" }],
    ["letter", "name", () => addLetter("x", null, { name: "The brass key" }), { title: "The brass key" }],
    ["letter", "content", () => addLetter("x", "The brass key"), { title: "Letter" }],
    ["task", "title", () => addTask("x", { title: "The brass key", completed_at: TS }), { title: "The brass key", done: true }],
    ["task", "notes", () => addTask("x", { notes: "The brass key" }), { title: "Task" }],
  ];
  it.each(cases)("finds a %s by its %s", async (kind, field, setUp, expected) => {
    setUp();
    expect(await search("BRASS key")).toEqual({
      results: [{ kind, id: "x", field, excerpt: "The brass key", matches: 1, chapter_id: null, done: false, title: "", ...expected }],
      more: [],
    });
  });

  it("lists the groups in order, and gives an item once with its first match and how many there are", async () => {
    db.raw.exec("UPDATE chapters SET synopsis = 'key' WHERE id IN ('c', 'c0')");
    addScene("scene", { summary: `${"long ".repeat(30)}key, key`, location: "Key West" });
    addNote("note", { body: "key" });
    addComment("feedback", { body: "key" });
    addEntry("entry", { name: "Key", aliases: '["Key ring"]' });
    addSeriesEntry("series_entry", { body: "key" });
    add("entry_relationships", { id: "rel", project_id: "p", from_id: "entry", to_series_entry_id: "series_entry", label: "key to" });
    addThread("thread", { note: "key" });
    addCut("cut", { body: "key" });
    addLetter("letter", "key");
    addTask("task", { title: "key" });
    const { results, more } = await search("key");
    expect(results.map((r) => r.id)).toEqual(
      ["c0", "c", "scene", "note", "feedback", "entry", "series_entry", "rel", "thread", "cut", "letter", "task"]);
    expect([...new Set(results.map((r) => r.kind))]).toEqual([...PLAN_KINDS]);
    expect(more).toEqual([]);
    expect(results[2]).toMatchObject({ field: "summary", matches: 3 });
    expect(results[2].excerpt).toMatch(/^….*long key, key$/);
    expect(results.find((r) => r.kind === "entry")).toMatchObject({ field: "name", matches: 2, excerpt: "Key" });
  });

  it("never matches across two fields or two other names", async () => {
    addEntry("x", { aliases: '["brass","key"]' });
    expect((await search('brass","key')).results).toEqual([]);
    expect((await search('","')).results).toEqual([]);
  });
});

describe("the term", () => {
  it("ignores case beyond A to Z, unless Match case is on", async () => {
    addTask("upper", { title: "ÉLAN" });
    addTask("lower", { title: "élan" });
    expect(ids(await search("Élan"))).toEqual(["lower", "upper"]);
    expect(ids(await search("élan", { case: "1" }))).toEqual(["lower"]);
    expect(ids(await search("élan", { case: "0" }))).toEqual(["lower", "upper"]);
  });

  it("takes regular expression and LIKE characters literally", async () => {
    addTask("literal", { title: "Why (a.b)*? 100% [x] c\\d_$" });
    addTask("other", { title: "Why aXb 1000 x cd" });
    for (const term of ["(a.b)*?", "100%", "[x]", "c\\d_$", "."]) expect(ids(await search(term))).toEqual(["literal"]);
  });

  it("is 1 to 200 characters once trimmed", async () => {
    addTask("x", { title: "k".repeat(200) });
    for (const params of [{}, { q: "" }, { q: "  " }, { q: "k".repeat(201) }]) {
      const res = await request(params as Record<string, string>);
      expect(res.status).toBe(400);
      expect(await res.text()).not.toContain("kkk");
    }
    expect(ids(await search(` ${"k".repeat(200)} `))).toEqual(["x"]);
  });
});

describe("what isn't searched", () => {
  it("leaves out deleted items, and cards, notes and synopses of a deleted chapter", async () => {
    db.raw.exec("UPDATE chapters SET synopsis = 'key' WHERE id = 'cx'");
    addScene("scene", { title: "key", chapter_id: "cx" });
    addNote("note", { body: "key", chapter_id: "cx" });
    addNote("passage", { body: "key", chapter_id: "cx", author: "reader", share_id: "mine" });
    addEntry("gone", { name: "key", deleted_at: GONE });
    addSeriesEntry("seriesGone", { name: "key", deleted_at: GONE });
    addEntry("live");
    addSeriesEntry("seriesLive");
    add("entry_relationships", { id: "r1", project_id: "p", from_id: "live", to_entry_id: "gone", label: "key" });
    add("entry_relationships", { id: "r2", project_id: "p", from_id: "live", to_series_entry_id: "seriesGone", label: "key" });
    add("series_entry_relationships", { id: "r3", series_id: "s", from_id: "seriesLive", to_id: "seriesGone", label: "key" });
    addLetter("letter", "key", { name: "key", deleted_at: GONE });
    addThread("thread", { name: "key" });
    addCut("cut", { body: "key" });
    addTask("task", { title: "key" });
    addComment("comment", { body: "key" });
    expect(ids(await search("key"))).toEqual(["comment", "thread", "cut", "task"]);
    // These four are deleted for good, by the routes the app uses.
    for (const path of ["threads/thread", "cuts/cut", "tasks/task", "projects/p/share/comments/comment"]) {
      expect((await worker.fetch(new Request(`https://lantern.test/api/${path}`, { method: "DELETE" }), env)).status).toBe(200);
    }
    expect(await search("key")).toEqual({ results: [], more: [] });
  });

  it("keeps what its own list keeps when a chapter is deleted, with no chapter to open", async () => {
    addComment("comment", { body: "key", chapter_id: "cx" });
    addCut("cut", { body: "key", chapter_id: "cx" });
    addCut("cutGone", { body: "key", chapter_id: null });
    addTask("task", { title: "key", chapter_id: "cx" });
    const { results } = await search("key");
    expect(results.map((r) => [r.id, r.title, r.chapter_id])).toEqual([
      ["comment", "Chapter cx", null], ["cutGone", "As cut", null], ["cut", "As cut", null], ["task", "key", null],
    ]);
    const listed = async (path: string) => (await (await worker.fetch(new Request(`https://lantern.test/api/projects/p/${path}`), env)).json() as { id: string }[]).map((r) => r.id);
    expect(await listed("feedback")).toEqual(["comment"]);
    expect(await listed("cuts")).toEqual(["cutGone", "cut"]);
    expect(await listed("tasks")).toEqual(["task"]);
  });

  it("leaves out another novel's items and another series' entries", async () => {
    const q = { project_id: "q" };
    db.raw.exec("UPDATE chapters SET synopsis = 'key' WHERE id = 'd'");
    addScene("scene", { ...q, title: "key", chapter_id: "d" });
    addScene("loose", { ...q, title: "key" });
    addNote("note", { ...q, body: "key", chapter_id: "d" });
    addComment("comment", { body: "key", share_id: "elsewhere", chapter_id: "d" });
    addEntry("entry", { ...q, name: "key" });
    addEntry("entry2", { ...q, name: "other" });
    addSeriesEntry("seriesEntry", { series_id: "s2", name: "key" });
    addSeriesEntry("seriesEntry2", { series_id: "s2", name: "other" });
    add("entry_relationships", { id: "r1", ...q, from_id: "entry", to_entry_id: "entry2", label: "key" });
    add("series_entry_relationships", { id: "r2", series_id: "s2", from_id: "seriesEntry", to_id: "seriesEntry2", label: "key" });
    addThread("thread", { ...q, name: "key" });
    addCut("cut", { ...q, body: "key", chapter_id: "d" });
    addLetter("letter", "key", { ...q, name: "key" });
    addTask("task", { ...q, title: "key" });
    expect((await search("key")).results).toEqual([]);
    // The same term finds all of it in its own novel.
    const own = await (await request({ q: "key" }, "q")).json() as PlanSearch;
    expect(new Set(own.results.map((r) => r.kind))).toEqual(new Set(PLAN_KINDS));
  });

  it("shows someone else's feedback to nobody but them", async () => {
    addComment("mineOnChapter", { body: "key" });
    addComment("theirsOnChapter", { body: "key", share_id: "theirs" });
    addNote("minePassage", { body: "key", author: "reader", share_id: "mine" });
    addNote("theirsPassage", { quote: "key", author: "reader", share_id: "theirs" });
    addNote("writer", { body: "key" });
    expect(ids(await search("key"))).toEqual(["minePassage", "writer", "mineOnChapter"]);
    const as = async (email?: string) => {
      const res = await searchPlan(new Request("https://lantern.test/api/projects/p/search?q=key"), env, { id: "p" }, email);
      return ids(await res.json() as PlanSearch);
    };
    expect(await as("someone@else")).toEqual(["theirsPassage", "writer", "theirsOnChapter"]);
    db.raw.exec("PRAGMA foreign_keys = OFF; UPDATE project_shares SET owner_email = 'unknown' WHERE id = 'theirs'");
    for (const email of [undefined, "", "unknown"]) expect(await as(email)).toEqual(["writer"]);
  });
});

describe("the Story Guide's series", () => {
  beforeEach(() => {
    addEntry("own", { name: "The Key" });
    addSeriesEntry("shared", { name: "The Key" });
    addSeriesEntry("other", { name: "Harbour" });
    add("entry_relationships", { id: "novelRel", project_id: "p", from_id: "own", to_series_entry_id: "other", label: "key of" });
    add("series_entry_relationships", { id: "seriesRel", series_id: "s", from_id: "shared", to_id: "other", label: "key of" });
  });

  it("finds the series' entries, even one the novel also names, and relationships of both", async () => {
    const { results } = await search("key");
    expect(results.map((r) => [r.kind, r.id, r.title])).toEqual([
      ["entry", "own", "The Key"], ["series_entry", "shared", "The Key"],
      ["relationship", "novelRel", "The Key and Harbour"], ["relationship", "seriesRel", "The Key and Harbour"],
    ]);
  });

  it("follows the novel out of its series", async () => {
    db.raw.exec("DELETE FROM series_books WHERE project_id = 'p'");
    expect(ids(await search("key"))).toEqual(["own"]);
  });
});

describe("limits", () => {
  /** `n` matching items of every kind. */
  function fill(n: number) {
    db.raw.exec("BEGIN");
    addEntry("hub");
    addSeriesEntry("seriesHub");
    for (let i = 0; i < n; i++) {
      add("chapters", { id: `ch${i}`, project_id: "p", title: "Chapter", position: 10 + i, synopsis: "key" });
      addScene(`s${i}`, { title: "key" });
      addNote(`n${i}`, { body: "key" });
      addComment(`f${i}`, { body: "key" });
      addEntry(`e${i}`, { name: `key ${i}` });
      addSeriesEntry(`se${i}`, { name: `key ${i}` });
      add("entry_relationships", { id: `r${i}`, project_id: "p", from_id: `e${i}`, to_entry_id: "hub", label: "key" });
      addThread(`t${i}`, { name: `key ${i}` });
      addCut(`c${i}`, { body: "key" });
      addLetter(`l${i}`, "key");
      addTask(`k${i}`, { title: "key" });
    }
    db.raw.exec("COMMIT");
  }
  const counts = (found: PlanSearch) => PLAN_KINDS.map((kind) => ids(found, kind).length);

  it("sends exactly 100 of a kind without saying there are more", async () => {
    fill(100);
    const found = await search("key");
    expect(counts(found)).toEqual(PLAN_KINDS.map(() => 100));
    expect(found.more).toEqual([]);
  });

  it("sends the first 100 of a kind and names those with others left over", async () => {
    fill(101);
    const found = await search("key");
    expect(counts(found)).toEqual(PLAN_KINDS.map(() => 100));
    expect(found.more).toEqual([...PLAN_KINDS]);
    db.raw.exec("DELETE FROM cuts WHERE id = 'c0'");
    expect((await search("key")).more).toEqual(PLAN_KINDS.filter((kind) => kind !== "cut"));
  });

  /** Counts what each read of a table's rows returns, and the most values bound to one statement. */
  function watchReads() {
    const seen = { cuts: [] as number[], entries: [] as number[], bound: 0 };
    const prepare = db.prepare;
    vi.spyOn(db, "prepare").mockImplementation((sql) => {
      const statement = prepare(sql);
      const bind = statement.bind.bind(statement);
      statement.bind = (...args) => {
        seen.bound = Math.max(seen.bound, args.length);
        const bound = bind(...args);
        const all = bound.all.bind(bound);
        bound.all = (async () => {
          const answer = await all();
          if (/^SELECT id, body, note/.test(sql)) seen.cuts.push(answer.results.length);
          if (/^SELECT id, name, aliases, body/.test(sql)) seen.entries.push(answer.results.length);
          return answer;
        }) as typeof bound.all;
        return bound;
      };
      return statement;
    });
    return seen;
  }

  it("reads a full set of cuts 50 at a time, newest first", async () => {
    db.raw.exec("BEGIN");
    const long = "x".repeat(MAX_CUT_CHARS - 3);
    for (let i = 0; i < MAX_CUTS; i++) {
      // The oldest cut has the only match of "brass"; the 120 newest have "key".
      addCut(`c${i}`, {
        body: i === 0 ? `${long}brass` : i < 20 ? long : i >= MAX_CUTS - 120 ? "key" : "Nothing here.",
        created_at: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString(),
      });
    }
    db.raw.exec("COMMIT");
    const seen = watchReads();
    expect(await search("brass")).toMatchObject({ results: [{ id: "c0", matches: 1 }], more: [] });
    expect(seen.cuts).toEqual(Array(MAX_CUTS / 50).fill(50));
    expect(seen.bound).toBeLessThanOrEqual(5);

    seen.cuts.length = 0;
    const found = await search("key");
    expect(ids(found)).toEqual(Array.from({ length: 100 }, (_, i) => `c${MAX_CUTS - 1 - i}`));
    expect(found.more).toEqual(["cut"]);
    // The 101st match is in the third page, so nothing after it is read.
    expect(seen.cuts).toEqual([50, 50, 50]);
  });

  it("splits long Story Guide notes over several reads and misses none", async () => {
    db.raw.exec("BEGIN");
    for (let i = 0; i < 30; i++) addEntry(`e${String(i).padStart(2, "0")}`, { body: `${"x".repeat(199_000)} key` });
    db.raw.exec("COMMIT");
    const seen = watchReads();
    expect(ids(await search("key"))).toHaveLength(30);
    expect(seen.entries).toEqual([12, 12, 6]);
  });
});

describe("errors and privacy", () => {
  it("says a letter couldn't be read instead of finding nothing, and logs nothing private", async () => {
    addLetter("good", "a secret key");
    addLetter("bad", "a secret key", { name: "Secret query" });
    const get = bucket.get.bind(bucket);
    vi.spyOn(bucket, "get").mockImplementation(async (key) => {
      if (key.includes("bad")) throw new Error("R2 failed near a secret key");
      return get(key);
    });
    const logs = (["error", "warn", "log", "info"] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => {}));
    const res = await request({ q: "secret key" });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "Lantern couldn't read one of this novel's letters, so it couldn't finish the search. Search again." });
    expect(logs.flatMap((log) => log.mock.calls)).toEqual([["planning search couldn't read a letter"]]);
  });

  it("logs nothing for a search that works, and never gives SQL the term", async () => {
    addTask("x", { title: "secret key" });
    const logs = (["error", "warn", "log", "info"] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => {}));
    const bound: unknown[] = [];
    const prepare = db.prepare;
    vi.spyOn(db, "prepare").mockImplementation((sql) => {
      bound.push(sql);
      const statement = prepare(sql);
      const bind = statement.bind.bind(statement);
      statement.bind = (...args) => { bound.push(...args); return bind(...args); };
      return statement;
    });
    expect(ids(await search("secret"))).toEqual(["x"]);
    expect(logs.flatMap((log) => log.mock.calls)).toEqual([]);
    expect(JSON.stringify(bound)).not.toContain("secret");
  });

  it("finds a letter that has no text yet by its name", async () => {
    addLetter("x", null, { name: "Synopsis" });
    expect(ids(await search("synopsis"))).toEqual(["x"]);
  });

  it("needs a signed-in writer and a novel that isn't deleted", async () => {
    expect((await request({ q: "key" }, "missing")).status).toBe(404);
    db.raw.exec("UPDATE projects SET archived_at = '2026-02-01' WHERE id = 'p'");
    expect((await request({ q: "key" })).status).toBe(200);
    db.raw.exec("UPDATE projects SET deleted_at = '2026-02-01' WHERE id = 'p'");
    expect((await request({ q: "key" })).status).toBe(404);
    env = { ...env, DEV_BYPASS: undefined, ACCESS_TEAM_DOMAIN: "team.example", ACCESS_AUD: "aud" } as unknown as Env;
    expect((await request({ q: "key" })).status).toBe(401);
  });
});

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import worker, { type Env } from "./index";
import { createMcpServer } from "./mcp/server";
import { memoryR2, sqliteD1 } from "./testing/d1";

// The connector's Story Guide tools for novels in a series, on the real-SQLite D1 double.

const ts = "2026-11-01T00:00:00.000Z";
let db: ReturnType<typeof sqliteD1>;
let env: Env;

function novel(id: string, title: string) {
  db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)").run(id, title, ts, ts);
}

function series(id: string, title: string, position: number) {
  db.raw.prepare("INSERT INTO series (id, title, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").run(id, title, position, ts, ts);
}

function member(projectId: string, seriesId: string, position: number) {
  db.raw.prepare("INSERT INTO series_books (project_id, series_id, position, added_at) VALUES (?, ?, ?, ?)").run(projectId, seriesId, position, ts);
}

function novelEntry(id: string, projectId: string, name: string, aliases: string[] = [], body = "", kind = "character") {
  db.raw.prepare(
    "INSERT INTO bible_entries (id, project_id, kind, name, aliases, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(id, projectId, kind, name, JSON.stringify(aliases), body, ts, ts);
}

function seriesEntry(id: string, seriesId: string, name: string, aliases: string[] = [], body = "", kind = "character") {
  db.raw.prepare(
    "INSERT INTO series_entries (id, series_id, kind, name, aliases, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(id, seriesId, kind, name, JSON.stringify(aliases), body, ts, ts);
}

beforeEach(() => {
  db = sqliteD1();
  env = { DB: db, BUCKET: memoryR2(), ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
  novel("alone", "A Novel Alone");
  novel("one", "Book One");
  novel("two", "Book Two");
  series("lamps", "The Lamp Cycle", 0);
  series("tides", "The Tide Books", 1);
  member("one", "lamps", 0);
  member("two", "lamps", 1);
});

async function call(name: string, args: Record<string, unknown>, canWrite = false) {
  const server = createMcpServer(env, { canWrite });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(a);
  const r = await client.callTool({ name, arguments: args });
  const text = (r as { content: { text: string }[] }).content[0].text;
  return r.isError ? { error: text } : JSON.parse(text);
}

type Listed = { id: string; name: string; source: string; series_title?: string; hidden_by?: { id: string; name: string }[]; reachable?: boolean };

describe("get_story_guide", () => {
  it("lists a novel outside any series as before, each entry marked as the novel's", async () => {
    novelEntry("n-mara", "alone", "Mara", ["The Keeper"], "x".repeat(400));
    novelEntry("n-tower", "alone", "The Tower", [], "", "place");
    seriesEntry("s-ghost", "lamps", "Ghost");
    const guide = await call("get_story_guide", { novel_id: "alone" });
    expect(guide).toEqual([
      { id: "n-mara", kind: "character", name: "Mara", aliases: ["The Keeper"], notes: `${"x".repeat(300)}…`, source: "novel" },
      { id: "n-tower", kind: "place", name: "The Tower", aliases: [], notes: "", source: "novel" },
    ]);
  });

  it("adds the series entries after the novel's own, labelled with the series", async () => {
    novelEntry("n-tess", "one", "Tess");
    seriesEntry("s-harbour", "lamps", "Harbour", [], "Where the boats come in.", "place");
    seriesEntry("s-oren", "lamps", "Oren", ["The Smith"], "Forges lamp-iron.");
    seriesEntry("s-gone", "lamps", "Gone");
    db.raw.prepare("UPDATE series_entries SET deleted_at = ? WHERE id = 's-gone'").run(ts);
    seriesEntry("s-tide", "tides", "Undertow");

    const guide: Listed[] = await call("get_story_guide", { novel_id: "one" });
    expect(guide.map((e) => [e.name, e.source])).toEqual([["Tess", "novel"], ["Oren", "series"], ["Harbour", "series"]]);
    expect(guide[1]).toEqual({
      id: "s-oren", kind: "character", name: "Oren", aliases: ["The Smith"], notes: "Forges lamp-iron.",
      source: "series", series_title: "The Lamp Cycle", hidden_by: [], reachable: true,
    });

    const places: Listed[] = await call("get_story_guide", { novel_id: "one", kind: "place" });
    expect(places.map((e) => e.name)).toEqual(["Harbour"]);
  });

  it("marks series entries a novel entry of the same name hides", async () => {
    novelEntry("n-mara", "one", "Mara", [], "Book One's Mara.");
    novelEntry("n-smith", "one", "Jory", ["The Smith"]);
    seriesEntry("s-mara", "lamps", "Mara", [], "The series' Mara.");
    seriesEntry("s-oren", "lamps", "Oren", ["The Smith"]);

    const guide: Listed[] = await call("get_story_guide", { novel_id: "one" });
    const byId = new Map(guide.map((e) => [e.id, e]));
    expect(byId.get("s-mara")).toMatchObject({ source: "series", hidden_by: [{ id: "n-mara", name: "Mara" }], reachable: false });
    expect(byId.get("s-oren")).toMatchObject({ hidden_by: [{ id: "n-smith", name: "Jory" }], reachable: true });

    // Book Two has no entry of its own, so the series' Mara is the one its links reach.
    const two: Listed[] = await call("get_story_guide", { novel_id: "two" });
    expect(two.find((e) => e.id === "s-mara")).toMatchObject({ hidden_by: [], reachable: true });
  });

  it("follows a novel into another series and out of every series", async () => {
    seriesEntry("s-mara", "lamps", "Mara");
    seriesEntry("s-undertow", "tides", "Undertow");
    const move = (seriesId: string | null) => worker.fetch(new Request(`https://lantern.test/api/projects/one/series`, {
      method: "PUT", body: JSON.stringify({ series_id: seriesId }), headers: { "content-type": "application/json" },
    }), env);

    expect((await move("tides")).status).toBe(200);
    let guide: Listed[] = await call("get_story_guide", { novel_id: "one" });
    expect(guide.map((e) => [e.name, e.series_title])).toEqual([["Undertow", "The Tide Books"]]);
    expect(await call("get_story_entry", { novel_id: "one", entry: "Mara" })).toEqual({ error: "No story guide entry is called “Mara”" });
    expect(await call("get_story_entry", { novel_id: "one", entry: "s-mara" })).toEqual({ error: "No story guide entry is called “s-mara”" });

    expect((await move(null)).status).toBe(200);
    guide = await call("get_story_guide", { novel_id: "one" });
    expect(guide).toEqual([]);
  });
});

describe("get_story_entry", () => {
  it("finds a novel's own entry by name or alias when the novel has no series", async () => {
    novelEntry("n-mara", "alone", "Mara Venn", ["Mara"], "Keeper of the light.");
    const mara = await call("get_story_entry", { novel_id: "alone", entry: " mara " });
    expect(mara).toMatchObject({ id: "n-mara", name: "Mara Venn", body: "Keeper of the light.", source: "novel" });
    expect(mara).not.toHaveProperty("project_id");
    expect(mara).not.toHaveProperty("hides_series_entries");
  });

  it("falls back to the series entry, by name, alias or id", async () => {
    seriesEntry("s-oren", "lamps", "Oren", ["The Smith"], "Forges lamp-iron.");
    for (const entry of ["Oren", "the smith", "s-oren"]) {
      const oren = await call("get_story_entry", { novel_id: "one", entry });
      expect(oren).toEqual(expect.objectContaining({
        id: "s-oren", name: "Oren", body: "Forges lamp-iron.", source: "series", series_title: "The Lamp Cycle",
        hidden_by: [], reachable: true,
      }));
      expect(oren).not.toHaveProperty("series_id");
    }
  });

  it("resolves a shared name to the novel's entry, as a link does, and names the series entry it hides", async () => {
    novelEntry("n-mara", "one", "Mara", [], "Book One's Mara.");
    seriesEntry("s-mara", "lamps", "Mara Vell", ["Mara"], "The series' Mara.");

    const mara = await call("get_story_entry", { novel_id: "one", entry: "Mara" });
    expect(mara).toMatchObject({
      id: "n-mara", source: "novel", body: "Book One's Mara.",
      hides_series_entries: [{ id: "s-mara", name: "Mara Vell", series_title: "The Lamp Cycle" }],
    });
    // The series entry's own name still reaches it; so does its id.
    expect(await call("get_story_entry", { novel_id: "one", entry: "Mara Vell" }))
      .toMatchObject({ id: "s-mara", hidden_by: [{ id: "n-mara", name: "Mara" }], reachable: true });
    expect(await call("get_story_entry", { novel_id: "two", entry: "Mara" })).toMatchObject({ id: "s-mara", source: "series" });
  });
});

describe("get_story_entry born", () => {
  it("gives a character's, the novel's or the series', and never one left on another kind", async () => {
    novelEntry("n-mara", "one", "Mara", [], "");
    seriesEntry("s-oren", "lamps", "Oren", [], "");
    db.raw.exec("UPDATE bible_entries SET kind = 'character', born = '14 June 1862'; UPDATE series_entries SET kind = 'character', born = '34 on Day 1'");
    expect((await call("get_story_entry", { novel_id: "one", entry: "Mara" })).born).toBe("14 June 1862");
    expect((await call("get_story_entry", { novel_id: "one", entry: "Oren" })).born).toBe("34 on Day 1");
    db.raw.exec("UPDATE bible_entries SET kind = 'note'");
    expect(await call("get_story_entry", { novel_id: "one", entry: "Mara" })).not.toHaveProperty("born");
    const refused = await call("update_story_entry", { entry_id: "s-oren", born: "1862" }, true);
    expect(refused.error).toContain("belongs to the series");
    expect(db.raw.prepare("SELECT born FROM series_entries").get()).toEqual({ born: "34 on Day 1" });
  });
});

describe("get_story_entry relationships", () => {
  const between = (id: string, project: string, from: string, to: string, toSeries: boolean, label: string, back = "") =>
    db.raw.prepare(`INSERT INTO entry_relationships (id, project_id, from_id, ${toSeries ? "to_series_entry_id" : "to_entry_id"}, label, back_label, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(id, project, from, to, label, back, ts, ts);
  const inSeries = (id: string, from: string, to: string, label: string, back = "") =>
    db.raw.prepare(`INSERT INTO series_entry_relationships (id, series_id, from_id, to_id, label, back_label, created_at, updated_at)
      VALUES (?, 'lamps', ?, ?, ?, ?, ?, ?)`).run(id, from, to, label, back, ts, ts);
  const read = async (novel_id: string, entry: string) => (await call("get_story_entry", { novel_id, entry })).relationships;

  beforeEach(() => {
    novelEntry("n-mara", "one", "Mara");
    novelEntry("n-tom", "one", "Tom");
    seriesEntry("s-oren", "lamps", "Oren");
    seriesEntry("s-forge", "lamps", "The Forge", [], "", "place");
    // The series' first, to show the novel's own still lead.
    inSeries("r0", "s-oren", "s-forge", "works at", "workplace of");
    between("r1", "one", "n-mara", "n-tom", false, "sister of");
    between("r2", "one", "n-mara", "s-oren", true, "apprentice of", "teacher of");
  });

  it("lists them by name from either end, and says which belong to the series", async () => {
    const [mara, tom, oren] = [["n-mara", "Mara", "novel"], ["n-tom", "Tom", "novel"], ["s-oren", "Oren", "series"]]
      .map(([id, name, source]) => ({ id, name, source }));
    const forge = { id: "s-forge", name: "The Forge", source: "series" };
    expect(await read("one", "Mara")).toEqual([
      { text: "sister of Tom", entry: tom, source: "novel" }, { text: "apprentice of Oren", entry: oren, source: "novel" },
    ]);
    expect(await read("one", "Tom")).toEqual([{ text: "Mara: sister of Tom", entry: mara, source: "novel" }]);
    expect(await read("one", "Oren")).toEqual([
      { text: "teacher of Mara", entry: mara, source: "novel" }, { text: "works at The Forge", entry: forge, source: "series" },
    ]);
    // Another novel of the series has the series' only.
    expect(await read("two", "Oren")).toEqual([{ text: "works at The Forge", entry: forge, source: "series" }]);
    expect(await read("two", "The Forge")).toEqual([{ text: "workplace of Oren", entry: oren, source: "series" }]);
  });

  it("leaves out those with a deleted end, and the series' once the novel has left it", async () => {
    db.raw.prepare("UPDATE bible_entries SET deleted_at = ? WHERE id = 'n-tom'").run(ts);
    expect((await read("one", "Mara")).map((r: { text: string }) => r.text)).toEqual(["apprentice of Oren"]);
    db.raw.prepare("DELETE FROM series_books WHERE project_id = 'one'").run();
    expect(await read("one", "Mara")).toEqual([]);
  });

  it("gives the chapters a relationship holds in, from either end", async () => {
    const chapter = (id: string, title: string, position: number) =>
      db.raw.prepare("INSERT INTO chapters (id, project_id, title, position, created_at, updated_at) VALUES (?, 'one', ?, ?, ?, ?)").run(id, title, position, ts, ts);
    chapter("c1", "Arrival", 0);
    chapter("c2", "Dismissed", 1);
    chapter("c3", "The wedding", 2);
    const hold = (from: string | null, until: string | null) =>
      db.raw.prepare("UPDATE entry_relationships SET from_chapter_id = ?, until_chapter_id = ? WHERE id = 'r1'").run(from, until);
    const other = (id: string, name: string) => ({ entry: { id, name, source: "novel" }, source: "novel" });
    const dismissed = { id: "c2", number: 2, title: "Dismissed" };
    const wedding = { id: "c3", number: 3, title: "The wedding" };

    hold("c2", "c3");
    const both = { from_chapter: dismissed, until_chapter: wedding };
    expect((await read("one", "Mara"))[0]).toEqual({
      text: "sister of Tom, from chapter 2, Dismissed, until chapter 3, The wedding", ...other("n-tom", "Tom"), ...both,
    });
    expect(await read("one", "Tom")).toEqual([{
      text: "Mara: sister of Tom, from chapter 2, Dismissed, until chapter 3, The wedding", ...other("n-mara", "Mara"), ...both,
    }]);

    // Only the sides that are set, and nothing for one that always holds or belongs to the series.
    hold(null, "c2");
    expect(await read("one", "Tom")).toEqual([{
      text: "Mara: sister of Tom, until chapter 2, Dismissed", ...other("n-mara", "Mara"), until_chapter: dismissed,
    }]);
    for (const r of [(await read("one", "Mara"))[1], ...(await read("one", "Oren"))]) {
      expect(Object.keys(r)).toEqual(["text", "entry", "source"]);
    }

    hold("c3", "c2");
    expect((await read("one", "Tom"))[0]).toMatchObject({ from_chapter: wedding, until_chapter: dismissed, chapters_reversed: true });

    // The ones after a deleted chapter are numbered as the client sees them in the outline.
    db.raw.prepare("UPDATE chapters SET deleted_at = ? WHERE id = 'c2'").run(ts);
    hold("c2", "c3");
    expect((await read("one", "Tom"))[0]).toEqual({
      text: "Mara: sister of Tom, from a deleted chapter, until chapter 2, The wedding", ...other("n-mara", "Mara"),
      from_chapter: { id: "c2", deleted: true }, until_chapter: { ...wedding, number: 2 },
    });
  });

  it("never logs them", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await read("one", "Mara");
      const logged = log.mock.calls.map((c) => String(c[0])).join("\n");
      expect(logged).toContain("get_story_entry");
      for (const secret of ["sister of", "apprentice", "Oren"]) expect(logged).not.toContain(secret);
    } finally {
      log.mockRestore();
    }
  });
});

describe("story guide writes", () => {
  it("refuses to change a series entry and leaves it alone", async () => {
    seriesEntry("s-oren", "lamps", "Oren", [], "Forges lamp-iron.");
    for (const args of [{ name: "Oren the Smith" }, { add_to_notes: "Has a limp." }]) {
      const r = await call("update_story_entry", { entry_id: "s-oren", ...args }, true);
      expect(r.error).toContain("belongs to the series “The Lamp Cycle”");
      expect(r.error).toContain("series' Story Guide in Lantern");
    }
    expect(db.raw.prepare("SELECT name, body FROM series_entries WHERE id = 's-oren'").get())
      .toEqual({ name: "Oren", body: "Forges lamp-iron." });
  });

  it("adds entries to the novel's guide only, saying when one hides a series entry", async () => {
    seriesEntry("s-oren", "lamps", "Oren", ["The Smith"]);
    const plain = await call("create_story_entry", { novel_id: "one", kind: "place", name: "Quay" }, true);
    expect(plain).not.toHaveProperty("hides_series_entries");

    const smith = await call("create_story_entry", { novel_id: "one", kind: "character", name: "Jory", aliases: ["The Smith"] }, true);
    expect(smith.hides_series_entries).toEqual([{ id: "s-oren", name: "Oren", series_title: "The Lamp Cycle" }]);
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM bible_entries WHERE project_id = 'one'").get()).toEqual({ n: 2 });
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM series_entries").get()).toEqual({ n: 1 });

    // The novel's own entries still change as before.
    const changed = await call("update_story_entry", { entry_id: smith.id, add_to_notes: "Apprentice." }, true);
    expect(changed).toMatchObject({ name: "Jory", notes: "Apprentice." });
  });

  it("logs tool calls without their arguments or the guide's text", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      seriesEntry("s-oren", "lamps", "Oren", [], "Secret forge notes.");
      await call("get_story_entry", { novel_id: "one", entry: "Oren" });
      await call("update_story_entry", { entry_id: "s-oren", notes: "Private words." }, true);
      const logged = log.mock.calls.map((c) => String(c[0])).join("\n");
      expect(logged).toContain("get_story_entry");
      for (const secret of ["Oren", "Secret forge", "Private words", "s-oren"]) expect(logged).not.toContain(secret);
    } finally {
      log.mockRestore();
    }
  });
});

describe("list_novels", () => {
  it("names each novel's series and its place in it", async () => {
    const novels: { id: string; series: unknown }[] = await call("list_novels", {});
    const byId = new Map(novels.map((n) => [n.id, n.series]));
    expect(byId.get("alone")).toBeNull();
    expect(byId.get("one")).toEqual({ id: "lamps", title: "The Lamp Cycle", book: 1 });
    expect(byId.get("two")).toEqual({ id: "lamps", title: "The Lamp Cycle", book: 2 });
  });
});

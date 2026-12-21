import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeEach, describe, expect, it } from "vitest";
import type { Outline } from "../shared/types";
import worker, { type Env } from "./index";
import { createMcpServer } from "./mcp/server";
import { memoryR2, sqliteD1 } from "./testing/d1";

// Chapter order and acts through the connector, against real SQLite with
// Lantern's migrations applied.

const NOVEL = "novel-1";
const OTHER = "novel-2";
const TS = "2026-11-01T00:00:00.000Z";

let db: ReturnType<typeof sqliteD1>;
let bucket: ReturnType<typeof memoryR2>;
let env: Env;

const key = (id: string, project = NOVEL) => `projects/${project}/chapters/${id}.md`;

function addChapter(id: string, project: string, position: number) {
  db.raw
    .prepare("INSERT INTO chapters (id, project_id, title, position, word_count, version, created_at, updated_at) VALUES (?, ?, ?, ?, 3, 2, ?, ?)")
    .run(id, project, `Chapter ${id}`, position, TS, TS);
  bucket.objects.set(key(id, project), `Text of ${id}.\n`);
}

beforeEach(() => {
  db = sqliteD1();
  bucket = memoryR2();
  env = { DB: db, BUCKET: bucket, ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
  for (const [id, title] of [[NOVEL, "The Lamplighter"], [OTHER, "Another"]]) {
    db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)").run(id, title, TS, TS);
  }
  ["a", "b", "c", "d"].forEach((id, i) => addChapter(id, NOVEL, i));
  addChapter("x", OTHER, 0);
});

async function connect(canWrite: boolean) {
  const server = createMcpServer(env, { canWrite });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(a);
  return client;
}

type Result = { isError?: boolean; content: { text: string }[]; structuredContent?: Record<string, unknown> };
const call = async (name: string, args: Record<string, unknown>) =>
  (await (await connect(true)).callTool({ name, arguments: args })) as Result;
const textOf = (r: Result) => r.content[0]?.text ?? "";
const out = (r: Result) => r.structuredContent?.result;

const app = async <T>(method: string, path: string, payload?: unknown) => {
  const res = await worker.fetch(new Request(`https://lantern.test${path}`, {
    method,
    headers: payload === undefined ? {} : { "content-type": "application/json" },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  }), env);
  return (await res.json()) as T;
};

const outline = (project = NOVEL) => app<Outline>("GET", `/api/projects/${project}`);
/** Book order as "act:chapter" pairs, with "-" for no act. */
const layout = async (project = NOVEL) => {
  const o = await outline(project);
  return o.chapters.map((c) => `${o.acts.find((a) => a.id === c.act_id)?.title ?? "-"}:${c.id}`);
};
const changes = () => db.raw.prepare("SELECT action, target_kind, target_id, chapter_id, summary, detail FROM claude_changes ORDER BY rowid").all() as {
  action: string; target_kind: string; target_id: string; chapter_id: string | null; summary: string; detail: string;
}[];
/** Everything about chapters that isn't order or act. */
const untouched = () => ({
  rows: db.raw.prepare("SELECT id, title, version, word_count, updated_at FROM chapters ORDER BY id").all(),
  text: [...bucket.objects.entries()].sort(),
  history: db.raw.prepare("SELECT COUNT(*) AS n FROM chapter_snapshots").get(),
  daily: db.raw.prepare("SELECT COUNT(*) AS n FROM daily_words").get(),
  drafts: db.raw.prepare("SELECT COUNT(*) AS n FROM claude_drafts").get(),
});
const acts = async (...specs: { start?: string; title: string }[]) => {
  for (const s of specs) await app("POST", `/api/projects/${NOVEL}/acts`, { startChapterId: s.start, title: s.title });
  return (await outline()).acts;
};

describe("which connections can change order and acts", () => {
  it("keeps the tools away from read-only connections and lists them for editing ones", async () => {
    const readOnly = (await (await connect(false)).listTools()).tools.map((t) => t.name);
    for (const name of ["move_chapter", "create_act", "rename_act"]) expect(readOnly).not.toContain(name);
    const refused = await (await connect(false)).callTool({ name: "move_chapter", arguments: { chapter_id: "a", before_chapter_id: null } });
    expect(refused.isError).toBe(true);
    expect(await layout()).toEqual(["-:a", "-:b", "-:c", "-:d"]);
    const editing = (await (await connect(true)).listTools()).tools;
    expect(editing.map((t) => t.name)).toEqual(expect.arrayContaining(["move_chapter", "create_act", "rename_act"]));
    expect(editing.some((t) => /delete|remove/.test(t.name) && t.name.includes("act"))).toBe(false);
    expect((await connect(true)).getInstructions()).toContain("move_chapter");
  });
});

describe("move_chapter", () => {
  it("moves a chapter to the front, the middle and the end without touching text, History or daily words", async () => {
    const before = untouched();
    expect((await call("move_chapter", { chapter_id: "c", before_chapter_id: "a" })).isError).toBeFalsy();
    expect(await layout()).toEqual(["-:c", "-:a", "-:b", "-:d"]);
    const middle = await call("move_chapter", { chapter_id: "d", before_chapter_id: "b" });
    expect(out(middle)).toMatchObject({ chapter_id: "d", number: 3, act_id: null });
    expect(await layout()).toEqual(["-:c", "-:a", "-:d", "-:b"]);
    await call("move_chapter", { chapter_id: "c", before_chapter_id: null });
    expect(await layout()).toEqual(["-:a", "-:d", "-:b", "-:c"]);
    expect(untouched()).toEqual(before);

    const log = changes();
    expect(log.map((c) => [c.action, c.target_kind, c.target_id])).toEqual([
      ["move_chapter", "chapter", "c"], ["move_chapter", "chapter", "d"], ["move_chapter", "chapter", "c"],
    ]);
    expect(log[0]).toMatchObject({ chapter_id: "c", summary: "Moved “Chapter c”", detail: "From chapter 3 to chapter 1" });
  });

  it("joins the act of the chapter it now follows when act_id is left out", async () => {
    await acts({ start: "c", title: "II" });
    // Before c, so it follows b: no act.
    await call("move_chapter", { chapter_id: "d", before_chapter_id: "c" });
    expect(await layout()).toEqual(["-:a", "-:b", "-:d", "II:c"]);
    // The end: follows c, in II.
    await call("move_chapter", { chapter_id: "a", before_chapter_id: null });
    expect(await layout()).toEqual(["-:b", "-:d", "II:c", "II:a"]);
    expect(changes().at(-1)?.detail).toBe("From chapter 1 to chapter 4, into “II”");
  });

  it("puts the chapter in act_id's act, or in no act for null", async () => {
    const [two] = await acts({ start: "c", title: "II" });
    await call("move_chapter", { chapter_id: "a", before_chapter_id: "d", act_id: two.id });
    expect(await layout()).toEqual(["-:b", "II:c", "II:a", "II:d"]);
    await call("move_chapter", { chapter_id: "b", before_chapter_id: null, act_id: two.id });
    expect(await layout()).toEqual(["II:c", "II:a", "II:d", "II:b"]);
    const moved = await call("move_chapter", { chapter_id: "d", before_chapter_id: null, act_id: null });
    expect(out(moved)).toMatchObject({ act_id: null, number: 1 });
    expect(await layout()).toEqual(["-:d", "II:c", "II:a", "II:b"]);
  });

  it("refuses a place outside the act it names", async () => {
    const [two] = await acts({ start: "c", title: "II" });
    const r = await call("move_chapter", { chapter_id: "d", before_chapter_id: "a", act_id: two.id });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("Nothing was changed");
    expect(await layout()).toEqual(["-:a", "-:b", "II:c", "II:d"]);
  });

  it("refuses a chapter or act from another novel", async () => {
    const r1 = await call("move_chapter", { chapter_id: "a", before_chapter_id: "x" });
    expect(r1.isError).toBe(true);
    expect(textOf(r1)).toContain("isn't a chapter in this novel");
    await app("POST", `/api/projects/${OTHER}/acts`, { startChapterId: "x", title: "Elsewhere" });
    const theirs = (await outline(OTHER)).acts[0];
    const r2 = await call("move_chapter", { chapter_id: "a", before_chapter_id: null, act_id: theirs.id });
    expect(r2.isError).toBe(true);
    expect(textOf(r2)).toContain("isn't an act in this novel");
    expect(await layout()).toEqual(["-:a", "-:b", "-:c", "-:d"]);
    expect(await layout(OTHER)).toEqual(["Elsewhere:x"]);
    expect(changes()).toEqual([]);
  });

  it("refuses when a chapter is added while the move runs", async () => {
    // Add a chapter just as the app's handler reads the chapter list, after the
    // tool built the new order from its own read.
    const prepare = db.prepare.bind(db);
    let reads = 0;
    db.prepare = ((sql: string) => {
      if (/FROM chapters WHERE project_id = \? AND deleted_at IS NULL ORDER BY position/.test(sql) && ++reads === 2) {
        addChapter("e", NOVEL, 4);
      }
      return prepare(sql);
    }) as typeof db.prepare;
    const r = await call("move_chapter", { chapter_id: "d", before_chapter_id: "a" });
    db.prepare = prepare;
    expect(r.isError).toBe(true);
    expect(textOf(r)).toBe("The chapters changed while moving this one. Read the outline again with get_outline and try again.");
    expect(await layout()).toEqual(["-:a", "-:b", "-:c", "-:d", "-:e"]);
    expect(changes()).toEqual([]);
  });
});

describe("create_act", () => {
  it("splits at start_chapter_id exactly as the app does", async () => {
    await call("create_act", { novel_id: NOVEL, start_chapter_id: "a", title: "I" });
    await call("create_act", { novel_id: NOVEL, start_chapter_id: "d", title: "III" });
    const r = await call("create_act", { novel_id: NOVEL, start_chapter_id: "b", title: "II" });
    expect(out(r)).toMatchObject({ act: { title: "II", position: 1 }, chapters: [{ id: "b" }, { id: "c" }] });
    expect(await layout()).toEqual(["I:a", "II:b", "II:c", "III:d"]);

    // The same calls through the app give the same book.
    const mcp = await layout();
    db.raw.prepare("UPDATE chapters SET act_id = NULL").run();
    db.raw.prepare("DELETE FROM acts").run();
    await acts({ start: "a", title: "I" }, { start: "d", title: "III" }, { start: "b", title: "II" });
    expect(await layout()).toEqual(mcp);

    const log = changes();
    expect(log.map((c) => [c.action, c.target_kind])).toEqual([["create_act", "act"], ["create_act", "act"], ["create_act", "act"]]);
    expect(log[2]).toMatchObject({ summary: "Started the act “II”", detail: "From “Chapter b”, 2 chapters", chapter_id: "b" });
  });

  it("adds an empty act at the end with a default title, touching no text", async () => {
    const before = untouched();
    const r = await call("create_act", { novel_id: NOVEL });
    expect(out(r)).toMatchObject({ act: { title: "Act 1" }, chapters: [] });
    expect(await layout()).toEqual(["-:a", "-:b", "-:c", "-:d"]);
    expect(untouched()).toEqual(before);
    expect(changes()[0]).toMatchObject({ detail: "No chapters yet", chapter_id: null });
  });

  it("refuses a start chapter from another novel", async () => {
    const r = await call("create_act", { novel_id: NOVEL, start_chapter_id: "x" });
    expect(r.isError).toBe(true);
    expect((await outline()).acts).toEqual([]);
    expect(changes()).toEqual([]);
  });
});

describe("rename_act", () => {
  it("renames an act and logs the old and new titles", async () => {
    const [act] = await acts({ start: "a", title: "I" });
    const r = await call("rename_act", { act_id: act.id, title: "  The Harbour  " });
    expect(out(r)).toMatchObject({ id: act.id, title: "The Harbour" });
    expect((await outline()).acts[0].title).toBe("The Harbour");
    expect(await layout()).toEqual(["The Harbour:a", "The Harbour:b", "The Harbour:c", "The Harbour:d"]);
    expect(changes()).toEqual([{
      action: "rename_act", target_kind: "act", target_id: act.id, chapter_id: null,
      summary: "Renamed the act “I”", detail: "Now “The Harbour”",
    }]);
  });

  it("refuses an unknown act and a blank title", async () => {
    const [act] = await acts({ title: "I" });
    expect((await call("rename_act", { act_id: "nope", title: "X" })).isError).toBe(true);
    expect((await call("rename_act", { act_id: act.id, title: "   " })).isError).toBe(true);
    expect((await outline()).acts[0].title).toBe("I");
    expect(changes()).toEqual([]);
  });
});

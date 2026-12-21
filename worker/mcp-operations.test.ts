import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeEach, describe, expect, it } from "vitest";
import worker, { type Env } from "./index";
import { createMcpServer } from "./mcp/server";
import { cleanupMcpOperations, OPERATION_REUSED } from "./mcp/operations";
import { memoryR2, sqliteD1 } from "./testing/d1";

// Safe retries for create_scene, add_margin_note, create_task and create_story_entry
// (docs/design/connector-gaps.md, Step 1), against real SQLite with Lantern's migrations applied.

const NOVEL = "novel-1";
const CH = "ch-1";
const TEXT = "Mara lit the lamp.\n\nThe tower waited in the dark.\n";

let db: ReturnType<typeof sqliteD1>;
let env: Env;

beforeEach(() => {
  db = sqliteD1();
  const bucket = memoryR2();
  env = { DB: db, BUCKET: bucket, ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
  const ts = "2026-11-01T00:00:00.000Z";
  db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)").run(NOVEL, "The Lamplighter", ts, ts);
  db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)").run("novel-2", "Another", ts, ts);
  db.raw
    .prepare("INSERT INTO chapters (id, project_id, title, position, word_count, version, created_at, updated_at) VALUES (?, ?, ?, 0, 10, 4, ?, ?)")
    .run(CH, NOVEL, "Arrival", ts, ts);
  bucket.objects.set(`projects/${NOVEL}/chapters/${CH}.md`, TEXT);
});

async function connect() {
  const server = createMcpServer(env, { canWrite: true });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(a);
  return client;
}

type ToolResult = { isError?: boolean; content: { text: string }[]; structuredContent?: { result: Record<string, unknown> } };
const call = async (name: string, args: Record<string, unknown>) =>
  (await (await connect()).callTool({ name, arguments: args })) as ToolResult;
const result = (r: ToolResult) => {
  expect(r.isError, r.content[0]?.text).toBeFalsy();
  return r.structuredContent!.result;
};
const count = (sql: string) => (db.raw.prepare(`SELECT COUNT(*) AS n FROM ${sql}`).get() as { n: number }).n;
const receipts = () => count("mcp_operations");
const logged = (action: string) => count(`claude_changes WHERE action = '${action}'`);

const OP = "6f1c1f2a-2b0d-4c4e-9a7e-0f3d9b0b6a11";
const OTHER = "0b7e1e44-77f5-4d0c-8e0e-5a1f4c2d9e33";

interface Case {
  tool: "create_scene" | "add_margin_note" | "create_task" | "create_story_entry";
  table: string;
  args: Record<string, unknown>;
  changed: Record<string, unknown>;
}

const cases: Case[] = [
  {
    tool: "create_scene", table: "scenes",
    args: { chapter_id: CH, title: "The lamp", summary: "Mara lights it.", story_time: "Day 3, evening" },
    changed: { chapter_id: CH, title: "The lamp", summary: "Mara lights it differently." },
  },
  {
    tool: "add_margin_note", table: "margin_notes",
    args: { chapter_id: CH, quote: "lit the lamp", body: "A stronger verb?" },
    changed: { chapter_id: CH, quote: "lit the lamp", body: "Something else" },
  },
  {
    tool: "create_task", table: "project_tasks",
    args: { novel_id: NOVEL, title: "Check the tower's height", priority: "high" },
    changed: { novel_id: NOVEL, title: "Check the tower's height", priority: "low" },
  },
  {
    tool: "create_story_entry", table: "bible_entries",
    args: { novel_id: NOVEL, kind: "place", name: "The Tower", aliases: ["Old Tower"], notes: "Grey stone." },
    changed: { novel_id: NOVEL, kind: "place", name: "The Tower", aliases: ["Old Tower"], notes: "Red brick." },
  },
];

describe.each(cases)("$tool with an operation_id", ({ tool, table, args, changed }) => {
  it("returns the first result on a retry and makes one row, one receipt and one log entry", async () => {
    const first = result(await call(tool, { ...args, operation_id: OP }));
    const again = result(await call(tool, { ...args, operation_id: OP }));
    expect(again).toEqual(first);
    expect(count(table)).toBe(1);
    expect(receipts()).toBe(1);
    if (tool !== "create_task") expect(logged(tool)).toBe(1);
    const receipt = db.raw.prepare("SELECT project_id, tool, target_id FROM mcp_operations").get();
    expect(receipt).toEqual({ project_id: NOVEL, tool, target_id: first.id });
  });

  it("treats key order and the operation_id's letter case as the same call", async () => {
    const first = result(await call(tool, { ...args, operation_id: OP }));
    const reordered = Object.fromEntries(Object.entries(args).reverse());
    const again = result(await call(tool, { ...reordered, operation_id: OP.toUpperCase() }));
    expect(again.id).toBe(first.id);
    expect(count(table)).toBe(1);
  });

  it("refuses the same operation_id with different input, and changes nothing", async () => {
    const first = result(await call(tool, { ...args, operation_id: OP }));
    const before = db.raw.prepare(`SELECT * FROM ${table}`).all();
    const refused = await call(tool, { ...changed, operation_id: OP });
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toBe(OPERATION_REUSED);
    expect(db.raw.prepare(`SELECT * FROM ${table}`).all()).toEqual(before);
    expect(receipts()).toBe(1);
    expect(db.raw.prepare("SELECT target_id FROM mcp_operations").get()).toEqual({ target_id: first.id });
  });

  it("makes one row when two calls with the same operation_id run at once", async () => {
    const [a, b] = await Promise.all([call(tool, { ...args, operation_id: OP }), call(tool, { ...args, operation_id: OP })]);
    expect(result(a).id).toBe(result(b).id);
    expect(count(table)).toBe(1);
    expect(receipts()).toBe(1);
    if (tool !== "create_task") expect(logged(tool)).toBe(1);
  });

  it("leaves no receipt when the create fails, so a retry can succeed", async () => {
    db.raw.exec(`CREATE TRIGGER fail_create BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'disk full'); END`);
    expect((await call(tool, { ...args, operation_id: OP })).isError).toBe(true);
    expect(count(table)).toBe(0);
    expect(receipts()).toBe(0);
    db.raw.exec("DROP TRIGGER fail_create");
    result(await call(tool, { ...args, operation_id: OP }));
    expect(count(table)).toBe(1);
    expect(receipts()).toBe(1);
  });

  it("makes nothing when the receipt can't be written", async () => {
    db.raw.exec("CREATE TRIGGER fail_receipt BEFORE INSERT ON mcp_operations BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    expect((await call(tool, { ...args, operation_id: OP })).isError).toBe(true);
    expect(count(table)).toBe(0);
    expect(receipts()).toBe(0);
  });

  it("without an operation_id writes no receipt", async () => {
    result(await call(tool, args));
    expect(count(table)).toBe(1);
    expect(receipts()).toBe(0);
  });
});

describe("operation ids across tools and novels", () => {
  it("refuses an operation_id already used by another tool", async () => {
    result(await call("create_task", { novel_id: NOVEL, title: "Task", operation_id: OP }));
    const refused = await call("create_story_entry", { novel_id: NOVEL, kind: "note", name: "Task", operation_id: OP });
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toBe(OPERATION_REUSED);
    expect(count("bible_entries")).toBe(0);
  });

  it("keeps each novel's operation ids apart", async () => {
    const a = result(await call("create_task", { novel_id: NOVEL, title: "Task", operation_id: OP }));
    const b = result(await call("create_task", { novel_id: "novel-2", title: "Task", operation_id: OP }));
    expect(b.id).not.toBe(a.id);
    expect(count("project_tasks")).toBe(2);
  });

  it("gives separate calls with separate ids separate rows", async () => {
    result(await call("create_task", { novel_id: NOVEL, title: "Task", operation_id: OP }));
    result(await call("create_task", { novel_id: NOVEL, title: "Task", operation_id: OTHER }));
    expect(count("project_tasks")).toBe(2);
  });

  it("returns a note's first result even after its chapter's text changes", async () => {
    const args = { chapter_id: CH, quote: "lit the lamp", body: "A stronger verb?", operation_id: OP };
    const first = result(await call("add_margin_note", args));
    (env.BUCKET as unknown as ReturnType<typeof memoryR2>).objects.set(`projects/${NOVEL}/chapters/${CH}.md`, "Rewritten.\n");
    db.raw.prepare("UPDATE chapters SET version = 5 WHERE id = ?").run(CH);
    expect(result(await call("add_margin_note", args))).toEqual(first);
    expect(count("margin_notes")).toBe(1);
  });

  it("returns a Story Guide entry's first result instead of a name clash", async () => {
    const args = { novel_id: NOVEL, kind: "character", name: "Mara", operation_id: OP };
    const first = result(await call("create_story_entry", args));
    expect(result(await call("create_story_entry", args))).toEqual(first);
    const plain = await call("create_story_entry", { novel_id: NOVEL, kind: "character", name: "Mara" });
    expect(plain.isError).toBe(true);
  });

  it("adds an unassigned scene card with its fields in one write", async () => {
    const scene = result(await call("create_scene", { novel_id: NOVEL, title: "Later", pov: "Mara", status: "drafted", operation_id: OP }));
    expect(scene).toMatchObject({ chapter_id: null, title: "Later", pov: "Mara", status: "drafted" });
    expect(db.raw.prepare("SELECT title, pov, status, chapter_id FROM scenes").get())
      .toEqual({ title: "Later", pov: "Mara", status: "drafted", chapter_id: null });
  });
});

describe("receipt cleanup", () => {
  const insert = (id: string, createdAt: string) => db.raw.prepare(
    `INSERT INTO mcp_operations (project_id, operation_id, tool, input_hash, target_id, result_json, created_at)
     VALUES (?, ?, 'create_task', 'hash', 't', '{}', ?)`,
  ).run(NOVEL, id, createdAt);

  it("removes receipts older than 30 days and keeps recent ones", async () => {
    const at = Date.parse("2026-12-21T03:17:00.000Z");
    insert("old", "2026-11-20T00:00:00.000Z");
    insert("recent", "2026-11-22T00:00:00.000Z");
    expect(await cleanupMcpOperations(env, at)).toBe(1);
    expect(db.raw.prepare("SELECT operation_id FROM mcp_operations").all()).toEqual([{ operation_id: "recent" }]);
  });

  it("runs in the daily cron", async () => {
    insert("old", new Date(Date.now() - 31 * 86_400_000).toISOString());
    insert("recent", new Date(Date.now() - 86_400_000).toISOString());
    const waits: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => waits.push(p), passThroughOnException() {} } as unknown as ExecutionContext;
    worker.scheduled({ cron: "17 3 * * *", scheduledTime: Date.now(), noRetry() {} } as ScheduledController, env, ctx);
    // This env has no backup bucket, so the backup that follows fails; the cleanup has already run.
    await Promise.allSettled(waits);
    expect(db.raw.prepare("SELECT operation_id FROM mcp_operations").all()).toEqual([{ operation_id: "recent" }]);
  });
});

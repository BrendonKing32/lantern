import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeEach, describe, expect, it } from "vitest";
import type { Env } from "./index";
import { createMcpServer } from "./mcp/server";
import { memoryR2, sqliteD1 } from "./testing/d1";

// list_claude_changes against real SQLite with Lantern's migrations applied.

const NOVEL = "novel-1";
const OTHER = "novel-2";
let db: ReturnType<typeof sqliteD1>;
let env: Env;

beforeEach(() => {
  db = sqliteD1();
  env = { DB: db, BUCKET: memoryR2(), ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
  const ts = "2026-11-01T00:00:00.000Z";
  for (const [id, title] of [[NOVEL, "The Lamplighter"], [OTHER, "Another Book"]]) {
    db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)").run(id, title, ts, ts);
  }
  for (const [id, project, position] of [["ch-1", NOVEL, 0], ["ch-2", NOVEL, 1], ["other-ch", OTHER, 0]] as const) {
    db.raw.prepare(
      "INSERT INTO chapters (id, project_id, title, position, word_count, version, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1, ?, ?)",
    ).run(id, project, `Chapter ${id}`, position, ts, ts);
  }
});

function change(project: string, id: string, createdAt: string, chapterId: string | null = "ch-1") {
  db.raw.prepare(
    `INSERT INTO claude_changes (id, project_id, created_at, action, target_kind, target_id, chapter_id, summary, detail)
     VALUES (?, ?, ?, 'edit_chapter', 'chapter', ?, ?, ?, 'detail')`,
  ).run(id, project, createdAt, chapterId ?? "entry-1", chapterId, `Change ${id}`);
}

interface Page {
  changes: { id: string; created_at: string; chapter_id: string | null; chapter_title: string | null; summary: string }[];
  next_cursor: string | null;
}

async function call(name: string, args: Record<string, unknown>, canWrite = false) {
  const server = createMcpServer(env, { canWrite });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(a);
  const r = await client.callTool({ name, arguments: args });
  const text = (r as { content: { text: string }[] }).content[0].text;
  return { isError: Boolean(r.isError), text, page: r.isError ? null : JSON.parse(text) as Page };
}

async function listAll(args: Record<string, unknown>) {
  const seen: string[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 100; i++) {
    const r = await call("list_claude_changes", { ...args, ...(cursor ? { cursor } : {}) });
    expect(r.isError).toBe(false);
    seen.push(...r.page!.changes.map((c) => c.id));
    if (!r.page!.next_cursor) return seen;
    cursor = r.page!.next_cursor;
  }
  throw new Error("never finished paging");
}

describe("list_claude_changes", () => {
  it("is offered on read-only connections", async () => {
    const server = createMcpServer(env);
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    const client = new Client({ name: "test", version: "1" });
    await client.connect(a);
    const tool = (await client.listTools()).tools.find((t) => t.name === "list_claude_changes");
    expect(tool?.annotations?.readOnlyHint).toBe(true);
    expect(tool?.description).toContain("180 days");
  });

  it("lists newest first and pages with no gaps or repeats despite equal times", async () => {
    // 230 changes sharing a handful of timestamps, inserted out of order.
    const ids: string[] = [];
    for (let i = 0; i < 230; i++) {
      const id = `c${String((i * 37) % 230).padStart(3, "0")}`;
      ids.push(id);
      change(NOVEL, id, `2026-11-0${1 + (i % 4)}T00:00:00.000Z`);
    }
    const first = await call("list_claude_changes", { novel_id: NOVEL });
    expect(first.page!.changes).toHaveLength(50);
    const times = first.page!.changes.map((c) => c.created_at);
    expect(times).toEqual([...times].sort().reverse());
    expect(first.page!.changes[0].chapter_title).toBe("Chapter ch-1");

    const seen = await listAll({ novel_id: NOVEL, limit: 7 });
    expect(seen).toHaveLength(230);
    expect(new Set(seen).size).toBe(230);
    expect(new Set(seen)).toEqual(new Set(ids));

    const big = await call("list_claude_changes", { novel_id: NOVEL, limit: 100 });
    expect(big.page!.changes).toHaveLength(100);
    expect((await call("list_claude_changes", { novel_id: NOVEL, limit: 101 })).isError).toBe(true);
  });

  it("narrows to one chapter and refuses a chapter from another novel", async () => {
    change(NOVEL, "a", "2026-11-02T00:00:00.000Z", "ch-1");
    change(NOVEL, "b", "2026-11-03T00:00:00.000Z", "ch-2");
    change(NOVEL, "c", "2026-11-04T00:00:00.000Z", null);
    const one = await call("list_claude_changes", { novel_id: NOVEL, chapter_id: "ch-2" });
    expect(one.page!.changes.map((c) => c.id)).toEqual(["b"]);

    const all = await call("list_claude_changes", { novel_id: NOVEL });
    expect(all.page!.changes.map((c) => c.id)).toEqual(["c", "b", "a"]);

    const refused = await call("list_claude_changes", { novel_id: NOVEL, chapter_id: "other-ch" });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("isn't in that novel");
  });

  it("never shows another novel's changes, even with its cursor", async () => {
    for (let i = 0; i < 5; i++) change(OTHER, `theirs-${i}`, "2026-11-02T00:00:00.000Z", "other-ch");
    change(NOVEL, "mine", "2026-11-02T00:00:00.000Z");
    const mine = await listAll({ novel_id: NOVEL });
    expect(mine).toEqual(["mine"]);

    const theirs = await call("list_claude_changes", { novel_id: OTHER, limit: 2 });
    const reused = await call("list_claude_changes", { novel_id: NOVEL, cursor: theirs.page!.next_cursor });
    expect(reused.isError).toBe(true);
    expect(reused.text).not.toContain("theirs");
  });

  it("refuses a cursor it didn't give", async () => {
    const r = await call("list_claude_changes", { novel_id: NOVEL, cursor: "not-a-cursor" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("isn't one list_claude_changes gave");
  });
});

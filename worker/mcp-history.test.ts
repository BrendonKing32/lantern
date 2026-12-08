import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeEach, describe, expect, it } from "vitest";
import type { Env } from "./index";
import { createMcpServer } from "./mcp/server";
import { memoryR2, sqliteD1 } from "./testing/d1";

// list_history and read_version against real SQLite with Lantern's migrations applied.

const NOVEL = "novel-1";
let db: ReturnType<typeof sqliteD1>;
let bucket: ReturnType<typeof memoryR2>;
let env: Env;

beforeEach(() => {
  db = sqliteD1();
  bucket = memoryR2();
  env = { DB: db, BUCKET: bucket, ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
  const ts = "2026-11-01T00:00:00.000Z";
  db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)").run(NOVEL, "The Lamplighter", ts, ts);
  for (const [id, position] of [["ch-1", 0], ["ch-2", 1]] as const) {
    db.raw.prepare(
      "INSERT INTO chapters (id, project_id, title, position, word_count, version, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 9, ?, ?)",
    ).run(id, NOVEL, `Chapter ${id}`, position, ts, ts);
  }
});

function snapshot(chapterId: string, id: string, createdAt: string, text: string | null) {
  db.raw.prepare(
    "INSERT INTO chapter_snapshots (id, chapter_id, version, word_count, reason, created_at) VALUES (?, ?, 1, 1, 'auto', ?)",
  ).run(id, chapterId, createdAt);
  if (text !== null) bucket.objects.set(`projects/${NOVEL}/chapters/${chapterId}/history/${id}.md`, text);
}

async function call(name: string, args: Record<string, unknown>) {
  const server = createMcpServer(env);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(a);
  const r = await client.callTool({ name, arguments: args });
  return { isError: Boolean(r.isError), text: (r as { content: { text: string }[] }).content[0].text };
}

describe("read_version", () => {
  it("reads a genuinely empty saved version as empty text", async () => {
    snapshot("ch-1", "empty", "2026-11-02T00:00:00.000Z", "");
    const r = await call("read_version", { chapter_id: "ch-1", version_id: "empty" });
    expect(r.isError).toBe(false);
    expect(r.text).toContain("(this version is empty)");
  });

  it("says so when the version's entry or its text is missing", async () => {
    const noEntry = await call("read_version", { chapter_id: "ch-1", version_id: "nope" });
    expect(noEntry).toMatchObject({ isError: true });
    expect(noEntry.text).toContain("isn't in this chapter's history");

    snapshot("ch-1", "lost", "2026-11-02T00:00:00.000Z", null);
    const noText = await call("read_version", { chapter_id: "ch-1", version_id: "lost" });
    expect(noText).toMatchObject({ isError: true });
    expect(noText.text).toContain("missing from storage");
    expect(noText.text).not.toContain("empty");
  });

  it("won't read another chapter's version", async () => {
    snapshot("ch-2", "theirs", "2026-11-02T00:00:00.000Z", "Chapter two's past.");
    const r = await call("read_version", { chapter_id: "ch-1", version_id: "theirs" });
    expect(r.isError).toBe(true);
    expect(r.text).not.toContain("Chapter two's past.");
  });
});

describe("list_history paging", () => {
  it("lists more versions than one page, newest first, with no gaps or repeats despite equal times", async () => {
    // 250 versions sharing a handful of timestamps, inserted out of order.
    const ids: string[] = [];
    for (let i = 0; i < 250; i++) {
      const id = `s${String((i * 37) % 250).padStart(3, "0")}`;
      ids.push(id);
      snapshot("ch-1", id, `2026-11-0${1 + (i % 4)}T00:00:00.000Z`, "x");
    }
    snapshot("ch-2", "other", "2026-11-09T00:00:00.000Z", "x");
    const seen: { id: string; created_at: string }[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const r = await call("list_history", { chapter_id: "ch-1", limit: 60, ...(cursor ? { cursor } : {}) });
      const page = JSON.parse(r.text) as { versions: { id: string; created_at: string }[]; next_cursor: string | null };
      seen.push(...page.versions);
      cursor = page.next_cursor;
      pages++;
    } while (cursor);
    expect(pages).toBe(5);
    expect(seen).toHaveLength(250);
    expect(new Set(seen.map((v) => v.id))).toEqual(new Set(ids));
    const sorted = [...seen].sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));
    expect(seen).toEqual(sorted);
  });

  it("defaults to pages of 100 and refuses a cursor from another chapter", async () => {
    for (let i = 0; i < 101; i++) snapshot("ch-1", `s${i}`, "2026-11-02T00:00:00.000Z", "x");
    const first = JSON.parse((await call("list_history", { chapter_id: "ch-1" })).text);
    expect(first.versions).toHaveLength(100);
    expect(first.next_cursor).toEqual(expect.any(String));
    const wrong = await call("list_history", { chapter_id: "ch-2", cursor: first.next_cursor });
    expect(wrong).toMatchObject({ isError: true });
    expect(wrong.text).toContain("another chapter");
    const last = JSON.parse((await call("list_history", { chapter_id: "ch-1", cursor: first.next_cursor })).text);
    expect(last.versions).toHaveLength(1);
    expect(last.next_cursor).toBeNull();
  });
});

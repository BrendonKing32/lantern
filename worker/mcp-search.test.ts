import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeEach, describe, expect, it } from "vitest";
import type { Env } from "./index";
import { createMcpServer } from "./mcp/server";
import { memoryR2, sqliteD1 } from "./testing/d1";

// search_book paging against real SQLite with Lantern's migrations applied.

const NOVEL = "novel-1";
let db: ReturnType<typeof sqliteD1>;
let bucket: ReturnType<typeof memoryR2>;
let env: Env;

function addChapter(id: string, position: number, text: string, version = 1) {
  const ts = "2026-11-01T00:00:00.000Z";
  db.raw.prepare(
    "INSERT INTO chapters (id, project_id, title, position, word_count, version, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?)",
  ).run(id, NOVEL, `Chapter ${id}`, position, version, ts, ts);
  bucket.objects.set(`projects/${NOVEL}/chapters/${id}.md`, text);
}

beforeEach(() => {
  db = sqliteD1();
  bucket = memoryR2();
  env = { DB: db, BUCKET: bucket, ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
  const ts = "2026-11-01T00:00:00.000Z";
  db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)").run(NOVEL, "The Lamplighter", ts, ts);
});

async function search(args: Record<string, unknown>) {
  const server = createMcpServer(env);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(a);
  const r = await client.callTool({ name: "search_book", arguments: { novel_id: NOVEL, ...args } });
  const text = (r as { content: { text: string }[] }).content[0].text;
  return r.isError ? { error: text } : JSON.parse(text);
}

/** Follow next_cursor to the end, returning every page. */
async function allPages(args: Record<string, unknown>) {
  const pages = [await search(args)];
  while (pages.at(-1).next_cursor) pages.push(await search({ ...args, cursor: pages.at(-1).next_cursor }));
  return pages;
}

describe("search_book paging", () => {
  it("returns every match in a chapter with more than 50, once each, in reading order", async () => {
    addChapter("a", 0, Array.from({ length: 120 }, (_, i) => `lamp ${i}`).join("\n"));
    const pages = await allPages({ query: "lamp" });
    expect(pages).toHaveLength(3);
    expect(pages[0]).toMatchObject({ total: 120, complete: false, stopped_because: "match_limit" });
    expect(pages[0].matches).toHaveLength(50);
    expect(pages[1]).toMatchObject({ total: 70 });
    expect(pages[2]).toMatchObject({ total: 20, complete: true, next_cursor: null, stopped_because: null });
    const lines = pages.flatMap((p) => p.matches.map((m: { line: number }) => m.line));
    expect(lines).toEqual(Array.from({ length: 120 }, (_, i) => i + 1));
  });

  it("counts several matches on one line and continues between them", async () => {
    addChapter("a", 0, `${"lamp ".repeat(49)}\nlamp lamp lamp`);
    const pages = await allPages({ query: "lamp" });
    expect(pages.map((p) => p.matches.length)).toEqual([50, 2]);
    expect(pages[1].matches.map((m: { line: number }) => m.line)).toEqual([2, 2]);
  });

  it("neither skips nor repeats matches across chapter pages", async () => {
    for (let i = 0; i < 25; i++) addChapter(`c${i}`, i, `lamp one\nlamp two\nlamp three`);
    const pages = await allPages({ query: "lamp" });
    const seen = pages.flatMap((p) => p.matches.map((m: { chapter: number; line: number }) => `${m.chapter}:${m.line}`));
    const expected = Array.from({ length: 25 }, (_, c) => [1, 2, 3].map((l) => `${c + 1}:${l}`)).flat();
    expect(seen).toEqual(expected);
    expect(new Set(seen).size).toBe(75);
    expect(pages.at(-1).complete).toBe(true);
  });

  it("gives a usable cursor when the chapter limit stops a search", async () => {
    for (let i = 0; i < 22; i++) addChapter(`c${i}`, i, i === 21 ? "the lamp" : "nothing here");
    const first = await search({ query: "lamp" });
    expect(first).toMatchObject({ total: 0, chapters_scanned: 20, complete: false, stopped_because: "chapter_limit" });
    expect(first.total_scope).toContain("chapters 1–20");
    const second = await search({ query: "lamp", cursor: first.next_cursor });
    expect(second).toMatchObject({ total: 1, chapters_scanned: 2, chapter_offset: 20, complete: true });
    expect(second.matches[0]).toMatchObject({ chapter: 22 });
  });

  it("gives a usable cursor when the byte limit stops a search", async () => {
    const big = `lamp\n${"x".repeat(11 * 1024 * 1024)}`;
    for (const [i, id] of ["a", "b", "c"].entries()) addChapter(id, i, big);
    const first = await search({ query: "lamp" });
    expect(first).toMatchObject({ total: 2, chapters_scanned: 2, complete: false, stopped_because: "byte_limit" });
    const second = await search({ query: "lamp", cursor: first.next_cursor });
    expect(second).toMatchObject({ total: 1, chapters_scanned: 1, chapter_offset: 2, complete: true });
    expect(second.matches[0]).toMatchObject({ chapter_id: "c", line: 1 });
  });

  it("refuses to continue inside a chapter that was saved again", async () => {
    addChapter("a", 0, Array.from({ length: 60 }, () => "lamp").join("\n"));
    const first = await search({ query: "lamp" });
    db.raw.prepare("UPDATE chapters SET version = 2 WHERE id = 'a'").run();
    bucket.objects.set(`projects/${NOVEL}/chapters/a.md`, `new opening\n${Array.from({ length: 60 }, () => "lamp").join("\n")}`);
    const stale = await search({ query: "lamp", cursor: first.next_cursor });
    expect(stale.error).toMatch(/saved again since this search began.*Start the search again/);
  });

  it("refuses a cursor once chapters are reordered, or from a different search", async () => {
    addChapter("a", 0, "lamp");
    for (let i = 1; i < 22; i++) addChapter(`c${i}`, i, "lamp");
    const first = await search({ query: "lamp" });
    expect((await search({ query: "LAMP", cursor: first.next_cursor })).error).toContain("different search");
    expect((await search({ query: "lamp", cursor: "nonsense" })).error).toContain("isn't one search_book gave");
    db.raw.prepare("UPDATE chapters SET position = position + 1 WHERE id = 'a'").run();
    db.raw.prepare("UPDATE chapters SET position = 0 WHERE id = 'c21'").run();
    expect((await search({ query: "lamp", cursor: first.next_cursor })).error).toContain("reordered");
  });

  it("keeps literal matching and case behaviour", async () => {
    addChapter("a", 0, "The Lamp, the lamp.\nA (lamp)* here.");
    expect((await search({ query: "lamp" })).total).toBe(3);
    expect((await search({ query: "Lamp", match_case: true })).total).toBe(1);
    expect((await search({ query: "(lamp)*" })).total).toBe(1);
  });
});

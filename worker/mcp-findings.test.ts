import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeEach, describe, expect, it } from "vitest";
import type { BookCheckResult, CheckResult } from "../shared/types";
import { lastBookCheck } from "./handlers/claude";
import { getGrammarLists } from "./handlers/grammar";
import { getPublication } from "./handlers/publication";
import { lastChapterCheck } from "./handlers/revisionPass";
import type { Env } from "./index";
import { createMcpServer } from "./mcp/server";
import { memoryR2, sqliteD1 } from "./testing/d1";

// list_check_findings, get_word_lists and get_publication against real SQLite with Lantern's migrations applied.

const TS = "2026-11-01T00:00:00.000Z";
let db: ReturnType<typeof sqliteD1>;
let env: Env;

function novel(id: string, dialect = "american") {
  db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at, dialect) VALUES (?, ?, ?, ?, ?)")
    .run(id, `Novel ${id}`, TS, TS, dialect);
}
function chapter(id: string, projectId: string, position = 0, updatedAt = TS) {
  db.raw.prepare(
    "INSERT INTO chapters (id, project_id, title, position, word_count, version, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1, ?, ?)",
  ).run(id, projectId, `Chapter ${id}`, position, TS, updatedAt);
}
function chapterCheck(id: string, projectId: string, chapterId: string, createdAt: string, quotes: string[]) {
  const result: CheckResult = {
    summary: `Summary ${id}`,
    findings: quotes.map((quote) => ({ kind: "contradiction", quote, entry: "Mara", explanation: `Why ${quote}`, suggestion: `Fix ${quote}` })),
    entries_checked: ["Mara"],
    model: "test-model",
    cost_usd: 0.01,
    checked_at: createdAt,
  };
  db.raw.prepare("INSERT INTO chapter_checks (id, project_id, chapter_id, result, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(id, projectId, chapterId, JSON.stringify(result), createdAt);
}
function bookCheck(id: string, projectId: string, findings: { chapter_id: string; quote: string }[]) {
  const result: BookCheckResult = {
    summary: `Book ${id}`,
    findings: findings.map(({ chapter_id, quote }) => ({
      kind: "timeline", chapter_id, chapter_title: `Chapter ${chapter_id}`, quote, conflicts_with: "Chapter 1",
      explanation: `Why ${quote}`, suggestion: `Fix ${quote}`,
    })),
    chapters_checked: 2,
    words_checked: 100,
    entries_checked: 1,
    model: "test-model",
    cost_usd: 0.5,
    checked_at: TS,
  };
  db.raw.prepare("INSERT INTO book_checks (id, project_id, result, created_at) VALUES (?, ?, ?, ?)")
    .run(id, projectId, JSON.stringify(result), TS);
}
function done(projectId: string, checkId: string, index: number) {
  db.raw.prepare("INSERT INTO revision_check_done (project_id, check_id, finding_index, done_at) VALUES (?, ?, ?, ?)")
    .run(projectId, checkId, index, TS);
}

beforeEach(() => {
  db = sqliteD1();
  env = { DB: db, BUCKET: memoryR2(), ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
  novel("n1", "british");
  novel("n2");
  chapter("c1", "n1", 0, "2026-11-05T00:00:00.000Z");
  chapter("c2", "n1", 1);
  chapter("c3", "n1", 2);
  chapter("other", "n2", 0);
});

async function call(name: string, args: Record<string, unknown>, canWrite = false) {
  const server = createMcpServer(env, { email: "author@example.com", canWrite });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(a);
  const r = await client.callTool({ name, arguments: args });
  const text = (r as { content: { text: string }[] }).content[0].text;
  return r.isError ? { error: text } : JSON.parse(text);
}

async function app(handler: typeof getPublication, id: string) {
  return (await handler(new Request("https://lantern/"), env, { id })).json();
}

describe("list_check_findings", () => {
  beforeEach(() => {
    chapterCheck("old", "n1", "c1", "2026-11-01T00:00:00.000Z", ["stale"]);
    chapterCheck("k1", "n1", "c1", "2026-11-02T00:00:00.000Z", ["first", "second"]);
    chapterCheck("k2", "n1", "c2", "2026-11-03T00:00:00.000Z", ["third"]);
    chapterCheck("k-other", "n2", "other", TS, ["elsewhere"]);
    bookCheck("b1", "n1", [{ chapter_id: "c1", quote: "book one" }, { chapter_id: "c2", quote: "book two" }]);
    bookCheck("b-other", "n2", [{ chapter_id: "other", quote: "other book" }]);
    done("n1", "k1", 0);
    done("n1", "b1", 1);
  });

  it("lists the latest check of each chapter and the book, leaving done findings out", async () => {
    const r = await call("list_check_findings", { novel_id: "n1" });
    expect(r.chapter_checks.map((c: { chapter_id: string; check_id: string }) => [c.chapter_id, c.check_id])).toEqual([["c1", "k1"], ["c2", "k2"]]);
    expect(r.chapter_checks[0]).toEqual({
      chapter_id: "c1",
      chapter_title: "Chapter c1",
      chapter_updated_at: "2026-11-05T00:00:00.000Z",
      check_id: "k1",
      checked_at: "2026-11-02T00:00:00.000Z",
      summary: "Summary k1",
      entries_checked: ["Mara"],
      findings: [{
        index: 1, kind: "contradiction", chapter_id: "c1", chapter_title: "Chapter c1", quote: "second", entry: "Mara",
        explanation: "Why second", suggestion: "Fix second", done: false,
      }],
      done_count: 1,
    });
    expect(r.book_check).toEqual({
      check_id: "b1", checked_at: TS, summary: "Book b1", chapters_checked: 2,
      findings: [{
        index: 0, kind: "timeline", chapter_id: "c1", chapter_title: "Chapter c1", quote: "book one",
        conflicts_with: "Chapter 1", explanation: "Why book one", suggestion: "Fix book one", done: false,
      }],
      done_count: 1,
    });
    const json = JSON.stringify(r);
    expect(json).not.toContain("stale");
    expect(json).not.toContain("elsewhere");
    expect(json).not.toContain("other book");
    expect(json).not.toContain("cost");
  });

  it("matches the app's stored checks, with done findings when asked for", async () => {
    const r = await call("list_check_findings", { novel_id: "n1", include_done: true });
    for (const check of r.chapter_checks) {
      const stored = await app(lastChapterCheck, check.chapter_id) as CheckResult & { check_id: string; done_findings: number[] };
      expect(check.check_id).toBe(stored.check_id);
      expect(check.checked_at).toBe(stored.checked_at);
      expect(check.findings.map(({ index: _i, done: _d, chapter_id: _c, chapter_title: _t, ...f }: Record<string, unknown>) => f)).toEqual(stored.findings);
      expect(check.findings.filter((f: { done: boolean }) => f.done).map((f: { index: number }) => f.index)).toEqual(stored.done_findings);
    }
    const book = await app(lastBookCheck, "n1") as BookCheckResult & { done_findings: number[] };
    expect(r.book_check.findings.map(({ index: _i, done: _d, ...f }: Record<string, unknown>) => f)).toEqual(book.findings);
    expect(r.book_check.findings.map((f: { done: boolean }) => f.done)).toEqual([false, true]);
  });

  it("narrows to one chapter, and refuses another novel's chapter", async () => {
    const r = await call("list_check_findings", { novel_id: "n1", chapter_id: "c2", include_done: true });
    expect(r.chapter_checks.map((c: { check_id: string }) => c.check_id)).toEqual(["k2"]);
    expect(r.book_check.findings.map((f: { quote: string }) => f.quote)).toEqual(["book two"]);
    expect((await call("list_check_findings", { novel_id: "n1", chapter_id: "c3" })).chapter_checks).toEqual([]);
    expect((await call("list_check_findings", { novel_id: "n1", chapter_id: "other" })).error).toContain("isn't in that novel");
  });

  it("leaves out deleted chapters' checks", async () => {
    db.raw.prepare("UPDATE chapters SET deleted_at = ? WHERE id = 'c2'").run(TS);
    const r = await call("list_check_findings", { novel_id: "n1" });
    expect(r.chapter_checks.map((c: { chapter_id: string }) => c.chapter_id)).toEqual(["c1"]);
  });

  it("returns empty results for a novel with no checks, and starts none", async () => {
    novel("n3");
    chapter("c9", "n3");
    const before = db.raw.prepare("SELECT (SELECT COUNT(*) FROM chapter_checks) + (SELECT COUNT(*) FROM book_checks) AS n").get();
    expect(await call("list_check_findings", { novel_id: "n3" })).toEqual({ chapter_checks: [], book_check: null, include_done: false });
    expect(db.raw.prepare("SELECT (SELECT COUNT(*) FROM chapter_checks) + (SELECT COUNT(*) FROM book_checks) AS n").get()).toEqual(before);
    expect((await call("list_check_findings", { novel_id: "missing" })).error).toBeDefined();
  });
});

describe("get_word_lists", () => {
  beforeEach(() => {
    const word = db.raw.prepare("INSERT INTO grammar_words (project_id, word, created_at) VALUES (?, ?, ?)");
    word.run("n1", "Venn", TS);
    word.run("n1", "glimmerlight", TS);
    word.run("n2", "Elsewhere", TS);
    db.raw.prepare("INSERT INTO grammar_ignored (project_id, hash, created_at) VALUES (?, ?, ?)").run("n1", "18446744073709551615", TS);
  });

  it("gives the dialect and dictionary words, as the app does, without ignored hashes", async () => {
    const r = await call("get_word_lists", { novel_id: "n1" });
    const lists = await app(getGrammarLists, "n1") as { words: string[] };
    expect(r).toEqual({ dialect: "british", dictionary_words: lists.words });
    expect(r.dictionary_words).toEqual(["Venn", "glimmerlight"]);
    expect(JSON.stringify(r)).not.toContain("18446744073709551615");
  });

  it("keeps each novel's words to itself", async () => {
    expect(await call("get_word_lists", { novel_id: "n2" })).toEqual({ dialect: "american", dictionary_words: ["Elsewhere"] });
    novel("n3");
    expect(await call("get_word_lists", { novel_id: "n3" })).toEqual({ dialect: "american", dictionary_words: [] });
  });
});

describe("get_publication", () => {
  it("gives each page with whether it's exported, and the print settings, as the app stores them", async () => {
    db.raw.prepare(
      `INSERT INTO publications (project_id, title_page, copyright, dedication, epigraph, acknowledgements, about_author,
         author, series, language, trim, cover_id, version)
       VALUES ('n1', '', '© 2026', 'For Ada', '  ', 'Thanks to all.', 'Lives by the sea.', 'B. King', 'Book One', 'en-GB', '5x8', NULL, 4)`,
    ).run();
    db.raw.prepare(
      `INSERT INTO publications (project_id, dedication, version) VALUES ('n2', 'Other dedication', 1)`,
    ).run();
    const r = await call("get_publication", { novel_id: "n1" });
    const stored = await app(getPublication, "n1") as Record<string, unknown>;
    for (const page of r.pages) expect(page.text).toBe(stored[page.id]);
    expect(r.pages.map((p: { id: string; placement: string; in_export: boolean }) => [p.id, p.placement, p.in_export])).toEqual([
      ["title_page", "title", true],
      ["copyright", "front", true],
      ["dedication", "front", true],
      ["epigraph", "front", false],
      ["acknowledgements", "back", true],
      ["about_author", "back", true],
    ]);
    expect(r.print).toEqual({
      author: "B. King", series: "Book One", language: "en-GB", trim: "5x8", trim_label: "5 x 8 inches", cover_id: null,
    });
    expect(r.version).toBe(stored.version);
    expect(JSON.stringify(r)).not.toContain("Other dedication");
  });

  it("gives the defaults for a novel with no publication settings", async () => {
    const r = await call("get_publication", { novel_id: "n2" });
    expect(r.pages.every((p: { text: string }) => p.text === "")).toBe(true);
    // An empty title page is still exported, with the book title and author; other empty pages aren't.
    expect(r.pages.filter((p: { in_export: boolean }) => p.in_export).map((p: { id: string }) => p.id)).toEqual(["title_page"]);
    expect(r.print).toMatchObject({ language: "en", trim: "6x9" });
    expect(r.version).toBe(0);
  });
});

describe("registration", () => {
  it("offers all three as read-only tools on read-only and write connections", async () => {
    for (const canWrite of [false, true]) {
      const server = createMcpServer(env, { email: "author@example.com", canWrite });
      const [a, b] = InMemoryTransport.createLinkedPair();
      await server.connect(b);
      const client = new Client({ name: "test", version: "1" });
      await client.connect(a);
      const { tools } = await client.listTools();
      for (const name of ["list_check_findings", "get_word_lists", "get_publication"]) {
        expect(tools.find((t) => t.name === name)?.annotations?.readOnlyHint).toBe(true);
      }
      expect(tools.find((t) => t.name === "list_check_findings")?.description).toContain("Private to the writer");
    }
  });
});

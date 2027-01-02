import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeEach, describe, expect, it } from "vitest";
import type { Env } from "./index";
import { createMcpServer } from "./mcp/server";
import { memoryR2, sqliteD1 } from "./testing/d1";

// list_pending_drafts and list_reader_feedback against real SQLite with Lantern's migrations applied.

const OWNER = "author@example.com";
const TS = "2026-11-01T00:00:00.000Z";
let db: ReturnType<typeof sqliteD1>;
let bucket: ReturnType<typeof memoryR2>;
let env: Env;

function novel(id: string) {
  db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)").run(id, `Novel ${id}`, TS, TS);
}
function chapter(id: string, projectId: string, position = 0, version = 3) {
  db.raw.prepare(
    "INSERT INTO chapters (id, project_id, title, position, word_count, version, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?)",
  ).run(id, projectId, `Chapter ${id}`, position, version, TS, TS);
  bucket.objects.set(`projects/${projectId}/chapters/${id}.md`, "Mara lit the lamp.\n");
}
function link(id: string, projectId: string, owner: string, label: string) {
  db.raw.prepare(
    "INSERT INTO project_shares (id, project_id, owner_email, token_hash, created_at, label) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(id, projectId, owner, `secret-hash-${id}`, TS, label);
}
function comment(id: string, shareId: string, chapterId: string, body: string, createdAt: string, resolvedAt: string | null = null) {
  db.raw.prepare(
    "INSERT INTO share_comments (id, share_id, chapter_id, display_name, body, created_at, resolved_at) VALUES (?, ?, ?, 'Sam', ?, ?, ?)",
  ).run(id, shareId, chapterId, body, createdAt, resolvedAt);
}
function question(id: string, shareId: string, chapterId: string | null, body: string) {
  db.raw.prepare("INSERT INTO share_questions (id, share_id, chapter_id, body, position, created_at) VALUES (?, ?, ?, ?, 0, ?)")
    .run(id, shareId, chapterId, body, TS);
}
function answer(questionId: string, key: string, body: string, createdAt: string, resolvedAt: string | null = null, updatedAt = createdAt) {
  db.raw.prepare(
    "INSERT INTO share_answers (question_id, answer_key, display_name, body, resolved_at, created_at, updated_at) VALUES (?, ?, 'Kim', ?, ?, ?, ?)",
  ).run(questionId, key, body, resolvedAt, createdAt, updatedAt);
}

beforeEach(() => {
  db = sqliteD1();
  bucket = memoryR2();
  env = { DB: db, BUCKET: bucket, ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
  novel("n1");
  novel("n2");
  chapter("c1", "n1", 0);
  chapter("c2", "n1", 1);
  chapter("other", "n2", 0);
});

async function call(name: string, args: Record<string, unknown>, { email = OWNER, canWrite = false } = {}) {
  const server = createMcpServer(env, { email, canWrite });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(a);
  const r = await client.callTool({ name, arguments: args });
  const text = (r as { content: { text: string }[] }).content[0].text;
  return r.isError ? { error: text } : JSON.parse(text);
}

describe("list_pending_drafts", () => {
  beforeEach(() => {
    const draft = db.raw.prepare(
      `INSERT INTO claude_drafts (chapter_id, project_id, version, base_version, word_count, ops, created_at, updated_at, text_key)
       VALUES (?, ?, ?, ?, ?, '[]', ?, ?, ?)`,
    );
    draft.run("c1", "n1", 2, 3, 120, TS, "2026-11-03T00:00:00.000Z", "k1");
    draft.run("c2", "n1", 1, 2, 80, TS, "2026-11-02T00:00:00.000Z", "k2");
    draft.run("other", "n2", 1, 3, 10, TS, "2026-11-04T00:00:00.000Z", "k3");
    bucket.objects.set("k1", "Draft text that must not be listed.");
  });

  it("lists each waiting draft with what's needed to act on it, and no text", async () => {
    const r = await call("list_pending_drafts", { novel_id: "n1" });
    expect(r.drafts).toEqual([
      {
        novel_id: "n1", novel_title: "Novel n1", chapter_id: "c1", chapter_title: "Chapter c1", draft_version: 2,
        base_version: 3, chapter_version: 3, word_count: 120, created_at: TS, updated_at: "2026-11-03T00:00:00.000Z",
        chapter_changed_since_draft_began: false,
      },
      expect.objectContaining({ chapter_id: "c2", base_version: 2, chapter_version: 3, chapter_changed_since_draft_began: true }),
    ]);
    expect(JSON.stringify(r)).not.toContain("must not be listed");
    expect(JSON.stringify(r)).not.toContain("k1");
    expect((await call("list_pending_drafts", {})).drafts.map((d: { chapter_id: string }) => d.chapter_id)).toEqual(["other", "c1", "c2"]);
  });

  it("leaves out drafts of deleted chapters and novels", async () => {
    db.raw.prepare("UPDATE chapters SET deleted_at = ? WHERE id = 'c2'").run(TS);
    db.raw.prepare("UPDATE projects SET deleted_at = ? WHERE id = 'n2'").run(TS);
    expect((await call("list_pending_drafts", {})).drafts.map((d: { chapter_id: string }) => d.chapter_id)).toEqual(["c1"]);
  });

  it("changes nothing", async () => {
    const before = db.raw.prepare("SELECT * FROM claude_drafts ORDER BY chapter_id").all();
    await call("list_pending_drafts", {}, { canWrite: true });
    expect(db.raw.prepare("SELECT * FROM claude_drafts ORDER BY chapter_id").all()).toEqual(before);
  });
});

describe("list_reader_feedback", () => {
  beforeEach(() => {
    link("mine", "n1", OWNER, "Beta readers");
    link("theirs", "n1", "someone@example.com", "Their link");
    link("mine-elsewhere", "n2", OWNER, "Other novel");
    comment("f1", "mine", "c1", "Loved the lamp.", "2026-11-02T00:00:00.000Z");
    comment("f2", "mine", "c2", "Slow start.", "2026-11-03T00:00:00.000Z");
    comment("f3", "mine", "c1", "Fixed now?", "2026-11-04T00:00:00.000Z", "2026-11-05T00:00:00.000Z");
    comment("x1", "theirs", "c1", "Not the author's link.", "2026-11-06T00:00:00.000Z");
    comment("x2", "mine-elsewhere", "other", "Wrong novel.", "2026-11-06T00:00:00.000Z");
    db.raw.prepare(
      `INSERT INTO margin_notes (id, project_id, chapter_id, quote, prefix, suffix, body, author, created_at, updated_at, share_id, reader_name)
       VALUES ('p1', 'n1', 'c1', 'lamp', '', '', 'A passage comment.', 'reader', ?, ?, 'mine', 'Sam')`,
    ).run(TS, TS);
  });

  it("lists the owner's chapter feedback for one novel, newest first, without passage comments or tokens", async () => {
    const r = await call("list_reader_feedback", { novel_id: "n1" });
    expect(r.feedback).toEqual([
      { kind: "comment", id: "f2", chapter_id: "c2", chapter_title: "Chapter c2", link_label: "Beta readers", reader_name: "Sam",
        body: "Slow start.", resolved_at: null, created_at: "2026-11-03T00:00:00.000Z", resolved: false },
      expect.objectContaining({ id: "f1", chapter_id: "c1" }),
    ]);
    const json = JSON.stringify(r);
    expect(json).not.toContain("A passage comment.");
    expect(json).not.toContain("secret-hash");
    expect(json).not.toContain("token");
    expect(json).not.toContain("Not the author's link.");
  });

  it("filters by chapter and can include resolved feedback", async () => {
    const r = await call("list_reader_feedback", { novel_id: "n1", chapter_id: "c1", include_resolved: true });
    expect(r.feedback.map((f: { id: string; resolved: boolean }) => [f.id, f.resolved])).toEqual([["f3", true], ["f1", false]]);
    expect((await call("list_reader_feedback", { novel_id: "n2", chapter_id: "c1" })).error).toContain("isn't in that novel");
  });

  it("pages with next_offset", async () => {
    const first = await call("list_reader_feedback", { novel_id: "n1", limit: 1 });
    expect(first.feedback.map((f: { id: string }) => f.id)).toEqual(["f2"]);
    expect(first.next_offset).toBe(1);
    const second = await call("list_reader_feedback", { novel_id: "n1", limit: 1, offset: 1 });
    expect(second.feedback.map((f: { id: string }) => f.id)).toEqual(["f1"]);
    expect(second.next_offset).toBeNull();
  });

  it("shows another owner nothing of this author's links, whatever ids they pass", async () => {
    const other = { email: "someone@example.com" };
    const r = await call("list_reader_feedback", { novel_id: "n1", include_resolved: true }, other);
    expect(r.feedback.map((f: { id: string }) => f.id)).toEqual(["x1"]);
    const byChapter = await call("list_reader_feedback", { novel_id: "n1", chapter_id: "c1", include_resolved: true }, other);
    expect(byChapter.feedback.map((f: { id: string }) => f.id)).toEqual(["x1"]);
    expect((await call("list_reader_feedback", { novel_id: "n2" }, other)).feedback).toEqual([]);
  });

  it("needs a signed-in identity", async () => {
    expect((await call("list_reader_feedback", { novel_id: "n1" }, { email: "" })).error).toContain("verified email");
  });

  it("leaves out feedback on deleted chapters and offers no way to resolve or delete it", async () => {
    db.raw.prepare("UPDATE chapters SET deleted_at = ? WHERE id = 'c2'").run(TS);
    expect((await call("list_reader_feedback", { novel_id: "n1" })).feedback.map((f: { id: string }) => f.id)).toEqual(["f1"]);
    const server = createMcpServer(env, { email: OWNER, canWrite: true });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    const client = new Client({ name: "test", version: "1" });
    await client.connect(a);
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toContain("list_reader_feedback");
    expect(names.filter((n) => /feedback/.test(n))).toEqual(["list_reader_feedback"]);
  });

  describe("with answers to the author's questions", () => {
    const KEY = "secret-answer-key";
    const at = (day: number) => `2026-11-${String(day).padStart(2, "0")}T00:00:00.000Z`;
    const list = async (args: object = {}) =>
      (await call("list_reader_feedback", { novel_id: "n1", ...args })).feedback as Record<string, unknown>[];
    const bodies = async (args: object = {}) => (await list(args)).map((item) => item.body);

    beforeEach(() => {
      question("q1", "mine", "c1", "Did you like Tom?");
      question("q-end", "mine", null, "Did you guess?");
      question("q-theirs", "theirs", "c1", "Their question?");
      answer("q1", KEY, "Not much.", at(10), null, at(20));
      answer("q-end", KEY, "On page one.", at(9));
      answer("q1", "another", "Dealt with.", at(8), at(9));
      answer("q-theirs", KEY, "Not for this author.", at(11));
    });

    it("lists them with comments, newest first, each after its question, and never the reader's key", async () => {
      const feedback = await list();
      expect(feedback).toEqual([
        { kind: "answer", id: null, chapter_id: "c1", chapter_title: "Chapter c1", asked_after: "chapter", link_label: "Beta readers",
          reader_name: "Kim", question_id: "q1", question: "Did you like Tom?", body: "Not much.", resolved_at: null, resolved: false,
          created_at: at(10), updated_at: at(20) },
        { kind: "answer", id: null, chapter_id: null, chapter_title: null, asked_after: "end_of_book", link_label: "Beta readers",
          reader_name: "Kim", question_id: "q-end", question: "Did you guess?", body: "On page one.", resolved_at: null, resolved: false,
          created_at: at(9), updated_at: at(9) },
        expect.objectContaining({ kind: "comment", id: "f2" }),
        expect.objectContaining({ kind: "comment", id: "f1" }),
      ]);
      const keys = Object.keys(feedback[0]);
      expect(keys.indexOf("question")).toBeLessThan(keys.indexOf("body"));
      const json = JSON.stringify(await call("list_reader_feedback", { novel_id: "n1", include_resolved: true }));
      expect(json).not.toMatch(/answer_key|secret-answer-key|another|secret-hash|Not for this author|"row"/);
    });

    it("covers answers with chapter_id and include_resolved, and leaves the end of the book to a call without a chapter", async () => {
      expect(await bodies({ chapter_id: "c1" })).toEqual(["Not much.", "Loved the lamp."]);
      expect(await bodies({ chapter_id: "c2" })).toEqual(["Slow start."]);
      const all = await list({ include_resolved: true });
      expect(all.map((item) => item.body)).toEqual(["Not much.", "On page one.", "Dealt with.", "Fixed now?", "Slow start.", "Loved the lamp."]);
      expect(all[2]).toMatchObject({ resolved: true, resolved_at: at(9) });
    });

    it("keeps answers from a revoked link, and leaves out those about a deleted chapter", async () => {
      db.raw.prepare("UPDATE project_shares SET revoked_at = ? WHERE id = 'mine'").run(TS);
      db.raw.prepare("UPDATE chapters SET deleted_at = ? WHERE id = 'c1'").run(TS);
      expect(await bodies({ include_resolved: true })).toEqual(["On page one.", "Slow start."]);
    });

    it("pages through both kinds with equal dates, skipping and repeating nothing", async () => {
      db.raw.exec("DELETE FROM share_answers; DELETE FROM share_comments;");
      for (let i = 0; i < 4; i++) {
        comment(`tie-${i}`, "mine", "c1", `Comment ${i}`, at(12));
        answer(i % 2 ? "q1" : "q-end", `key-${i}`, `Answer ${i}`, at(12));
      }
      const whole = await bodies();
      expect([...whole].sort()).toEqual([..."0123"].flatMap((i) => [`Answer ${i}`, `Comment ${i}`]).sort());
      for (const limit of [1, 3]) {
        const paged: unknown[] = [];
        let offset: number | null = 0;
        while (offset !== null) {
          const page: { feedback: { body: string }[]; next_offset: number | null } = await call("list_reader_feedback", { novel_id: "n1", limit, offset });
          paged.push(...page.feedback.map((item) => item.body));
          offset = page.next_offset;
        }
        expect(paged).toEqual(whole);
      }
    });
  });
});

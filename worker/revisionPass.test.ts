import { beforeEach, describe, expect, it } from "vitest";
import type { RevisionPassItem } from "../shared/types";
import { revisionPass } from "../src/schemas";
import worker, { type Env } from "./index";
import { memoryR2, sqliteD1 } from "./testing/d1";

let db: ReturnType<typeof sqliteD1>;
let env: Env;
const stamp = "2026-12-01T12:00:00.000Z";
const chapterFinding = {
  kind: "contradiction", quote: "She arrived at noon.", entry: "Mara",
  explanation: "The story guide says she arrives at dusk.", suggestion: "Check the time.",
};
const bookFinding = {
  kind: "timeline", chapter_id: "c2", chapter_title: "Second",
  quote: "He left in the morning.", conflicts_with: "Chapter 1",
  explanation: "The previous chapter places this at night.", suggestion: "",
};

beforeEach(() => {
  db = sqliteD1();
  env = { DB: db, BUCKET: memoryR2(), ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
  db.raw.exec("PRAGMA foreign_keys = ON");
  db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p', 'Book', ?, ?)").run(stamp, stamp);
  db.raw.exec(`INSERT INTO chapters (id, project_id, title, position, created_at, updated_at) VALUES
    ('c1', 'p', 'First', 0, '${stamp}', '${stamp}'),
    ('c2', 'p', 'Second', 1, '${stamp}', '${stamp}');`);
  db.raw.prepare(
    "INSERT INTO project_shares (id, project_id, owner_email, token_hash, created_at, label) VALUES ('share', 'p', 'dev@localhost', ?, ?, 'Beta round')",
  ).run("a".repeat(64), stamp);
});

const request = (method: string, path: string, payload?: unknown) => worker.fetch(new Request(`https://lantern.test${path}`, {
  method,
  headers: payload === undefined ? {} : { "content-type": "application/json" },
  body: payload === undefined ? undefined : JSON.stringify(payload),
}), env);

function addChecks() {
  const chapterId = "chapter-check";
  const bookId = "book-check";
  db.raw.prepare("INSERT INTO chapter_checks (id, project_id, chapter_id, result, created_at) VALUES (?, 'p', 'c1', ?, ?)")
    .run(chapterId, JSON.stringify({ summary: "Review.", findings: [chapterFinding], checked_at: stamp }), stamp);
  db.raw.prepare("INSERT INTO book_checks (id, project_id, result, created_at) VALUES (?, 'p', ?, ?)")
    .run(bookId, JSON.stringify({
      summary: "Review.", findings: [bookFinding], chapters_checked: 2, words_checked: 20,
      entries_checked: 1, model: "test", cost_usd: 0, checked_at: stamp,
    }), stamp);
  return { chapterId, bookId };
}

describe("Revision pass", () => {
  it("collects unresolved notes, reader feedback, current check findings and waiting drafts in chapter order", async () => {
    addChecks();
    db.raw.exec(`INSERT INTO margin_notes
      (id, project_id, chapter_id, quote, prefix, suffix, body, author, created_at, updated_at)
      VALUES ('writer-note', 'p', 'c1', 'noon', '', '', 'Check this timing.', 'writer', '${stamp}', '${stamp}'),
             ('reader-note', 'p', 'c1', 'noon', '', '', 'This feels early.', 'reader', '${stamp}', '${stamp}'),
             ('resolved-note', 'p', 'c1', 'noon', '', '', 'Already fixed.', 'writer', '${stamp}', '${stamp}');`);
    db.raw.prepare("UPDATE margin_notes SET resolved_at = ? WHERE id = 'resolved-note'").run(stamp);
    db.raw.exec(`INSERT INTO share_comments (id, share_id, chapter_id, display_name, body, created_at)
      VALUES ('chapter-comment', 'share', 'c1', 'Sam', 'I was confused here.', '${stamp}');
      INSERT INTO margin_notes
        (id, project_id, chapter_id, quote, prefix, suffix, body, author, created_at, updated_at, share_id, reader_name)
        VALUES ('passage-comment', 'p', 'c1', 'noon', '', '', 'Maybe clarify this.', 'reader', '${stamp}', '${stamp}', 'share', 'Lee');
      INSERT INTO claude_drafts
        (chapter_id, project_id, version, base_version, word_count, ops, created_at, updated_at)
        VALUES ('c2', 'p', 2, 1, 120, '[]', '${stamp}', '${stamp}');`);

    const response = await request("GET", "/api/projects/p/revision-pass");
    expect(response.status).toBe(200);
    const { items } = await response.json() as { items: Array<Record<string, unknown>> };
    expect(items).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "note", id: "writer-note", chapter_id: "c1" }),
      expect.objectContaining({ kind: "feedback", feedback_kind: "chapter", id: "chapter-comment", reader_name: "Sam" }),
      expect.objectContaining({ kind: "feedback", feedback_kind: "passage", id: "passage-comment", quote: "noon" }),
      expect.objectContaining({ kind: "finding", check_id: "chapter-check", check_type: "chapter", chapter_id: "c1" }),
      expect.objectContaining({ kind: "finding", check_id: "book-check", check_type: "book", chapter_id: "c2" }),
      expect.objectContaining({ kind: "draft", chapter_id: "c2", version: 2 }),
    ]));
    expect(items).toHaveLength(6);
    expect(items.findIndex((item) => item.chapter_id === "c1")).toBeLessThan(items.findIndex((item) => item.chapter_id === "c2"));
  });

  it("marks check findings done on the server and returns that state to other reads", async () => {
    const { chapterId } = addChecks();
    expect((await request("PATCH", `/api/projects/p/revision-pass/${chapterId}`, { finding_index: 0, done: true })).status).toBe(200);

    const pass = await (await request("GET", "/api/projects/p/revision-pass")).json() as { items: Array<Record<string, unknown>> };
    expect(pass.items.some((item) => item.kind === "finding" && item.check_id === chapterId)).toBe(false);
    expect(await (await request("GET", "/api/chapters/c1/check")).json()).toMatchObject({
      check_id: chapterId,
      done_findings: [0],
    });

    expect((await request("PATCH", `/api/projects/p/revision-pass/${chapterId}`, { finding_index: 1, done: true })).status).toBe(404);
    expect((await request("PATCH", `/api/projects/p/revision-pass/${chapterId}`, { finding_index: 0, done: "yes" })).status).toBe(400);
  });

  it("only lists reader feedback belonging to the signed-in writer", async () => {
    db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES ('other', 'Other', ?, ?)").run(stamp, stamp);
    db.raw.prepare("INSERT INTO chapters (id, project_id, title, position, created_at, updated_at) VALUES ('other-chapter', 'other', 'Other', 0, ?, ?)")
      .run(stamp, stamp);
    db.raw.prepare("INSERT INTO project_shares (id, project_id, owner_email, token_hash, created_at, label) VALUES ('other-share', 'p', 'someone-else', ?, ?, 'Private')")
      .run("b".repeat(64), stamp);
    db.raw.prepare("INSERT INTO share_comments (id, share_id, chapter_id, display_name, body, created_at) VALUES ('private', 'other-share', 'c1', 'Reader', 'Private comment', ?)")
      .run(stamp);

    const response = await request("GET", "/api/projects/p/revision-pass");
    expect(await response.text()).not.toContain("Private comment");
  });

  describe("with readers' answers", () => {
    const KEY = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const OTHER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const question = (id: string, chapterId: string | null, body: string, share = "share") => db.raw.prepare(
      "INSERT INTO share_questions (id, share_id, chapter_id, body, position, created_at) VALUES (?, ?, ?, ?, 0, ?)").run(id, share, chapterId, body, stamp);
    const answer = (id: string, body: string, key = KEY, at = stamp, resolvedAt: string | null = null) => db.raw.prepare(
      "INSERT INTO share_answers (question_id, answer_key, display_name, body, resolved_at, created_at, updated_at) VALUES (?, ?, 'Kim', ?, ?, ?, ?)")
      .run(id, key, body, resolvedAt, at, at);
    const pass = async () => {
      const response = await request("GET", "/api/projects/p/revision-pass");
      expect(response.status).toBe(200);
      return revisionPass(await response.json(), "pass").items;
    };
    const words = (items: RevisionPassItem[]) => items.map((item) => "body" in item ? item.body : item.kind);

    it("lists open ones with their question, by chapter and then the end of the book", async () => {
      addChecks();
      question("end", null, "Did you guess?");
      question("first", "c1", "Did you like Tom?");
      answer("end", "On page one.", KEY, "2026-12-09T00:00:00.000Z");
      answer("first", "Not much.", KEY, "2026-12-02T00:00:00.000Z");
      answer("first", "A lot.", OTHER, "2026-12-03T00:00:00.000Z");
      answer("first", "Dealt with.", "done", stamp, stamp);
      const items = await pass();
      expect(words(items)).toEqual(["A lot.", "Not much.", "finding", "finding", "On page one."]);
      expect(items[1]).toEqual({
        kind: "answer", question_id: "first", answer_key: KEY, chapter_id: "c1", chapter_title: "First", question: "Did you like Tom?",
        reader_name: "Kim", body: "Not much.", share_label: "Beta round", created_at: "2026-12-02T00:00:00.000Z", updated_at: "2026-12-02T00:00:00.000Z",
      });
      expect(items[4]).toMatchObject({ kind: "answer", chapter_id: null, chapter_title: null, question: "Did you guess?" });
    });

    it("keeps those of a revoked link or a chapter its link doesn't show, but not someone else's or a deleted chapter's", async () => {
      db.raw.exec(`INSERT INTO milestones (id, project_id, name, created_at, chapter_count, word_count) VALUES ('m', 'p', 'Draft', '${stamp}', 0, 0);
        INSERT INTO project_shares (id, project_id, owner_email, token_hash, created_at, label, milestone_id) VALUES ('old', 'p', 'dev@localhost', 'h1', '${stamp}', 'Old draft', 'm');
        INSERT INTO project_shares (id, project_id, owner_email, token_hash, created_at, label) VALUES ('theirs', 'p', 'someone-else', 'h2', '${stamp}', 'Private');
        UPDATE project_shares SET revoked_at = '${stamp}' WHERE id = 'share';
        UPDATE chapters SET deleted_at = '${stamp}' WHERE id = 'c2';`);
      question("revoked", "c1", "Revoked?");
      question("not-shown", "c1", "Not in the copy?", "old");
      question("deleted", "c2", "Deleted?");
      question("theirs", null, "Theirs?", "theirs");
      for (const id of ["revoked", "not-shown", "deleted", "theirs"]) answer(id, id);
      expect(words(await pass()).sort()).toEqual(["not-shown", "revoked"]);
    });

    it("drops one marked done on a revoked link, and lists it again when the reader changes it", async () => {
      const link = await (await request("POST", "/api/projects/p/shares", { label: "Round two" })).json() as { id: string; token: string };
      const asked = await (await request("POST", `/api/shares/${link.id}/questions`, { chapterId: null, body: "Did you guess?" })).json() as { id: string };
      const send = async (body: string) => expect((await request("PUT", `/api/share/${link.token}/questions/${asked.id}/answer`,
        { key: KEY, question: "Did you guess?", displayName: "", body })).status).toBe(200);
      const done = async (answer: string) => expect((await request("PATCH", `/api/share-questions/${asked.id}/answers`, { key: KEY, answer, resolved: true })).status).toBe(200);
      await send("No.");
      await done("No.");
      expect(await pass()).toEqual([]);
      await send("Yes, in the end.");
      expect(words(await pass())).toEqual(["Yes, in the end."]);
      await request("DELETE", `/api/shares/${link.id}`);
      expect(words(await pass())).toEqual(["Yes, in the end."]);
      await done("Yes, in the end.");
      expect(await pass()).toEqual([]);
    });
  });
});

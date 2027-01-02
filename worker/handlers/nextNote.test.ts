import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_NEXT_NOTE_CHARS } from "../../shared/nextNote";
import type { NextNote, ProjectDetail } from "../../shared/types";
import worker, { type Env } from "../index";
import { createMcpServer } from "../mcp/server";
import { memoryR2, sqliteD1 } from "../testing/d1";

const checks = vi.hoisted(() => ({ chapter: vi.fn(), book: vi.fn() }));
vi.mock("../check", () => ({ checkChapter: checks.chapter, draftBibleEntry: vi.fn() }));
vi.mock("../bookCheck", () => ({ prepareBookCheck: checks.book }));

let db: ReturnType<typeof sqliteD1>;
let bucket: ReturnType<typeof memoryR2>;
let env: Env;
const ts = "2026-01-01T00:00:00.000Z";

beforeEach(() => {
  db = sqliteD1();
  bucket = memoryR2();
  env = { DB: db, BUCKET: bucket, ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
  db.raw.exec(`
    PRAGMA foreign_keys = ON;
    INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p', 'Book', '${ts}', '${ts}'), ('q', 'Other', '${ts}', '${ts}');
    INSERT INTO chapters (id, project_id, title, position, word_count, version, created_at, updated_at) VALUES
      ('c', 'p', 'Chapter 1', 0, 3, 1, '${ts}', '${ts}'),
      ('c2', 'p', 'Chapter 2', 1, 0, 0, '${ts}', '${ts}'),
      ('other', 'q', 'Elsewhere', 0, 0, 0, '${ts}', '${ts}');
  `);
  bucket.objects.set("projects/p/chapters/c.md", "A lantern glows.");
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const call = (method: string, path: string, input?: unknown) => worker.fetch(new Request(`https://lantern.test${path}`, {
  method,
  headers: input === undefined ? {} : { "content-type": "application/json" },
  body: input === undefined ? undefined : JSON.stringify(input),
}), env);
const put = (input: unknown, project = "p") => call("PUT", `/api/projects/${project}/next-note`, input);
const remove = (was: unknown, project = "p") => call("DELETE", `/api/projects/${project}/next-note`, { was });
const save = async (input: Record<string, unknown>) => {
  const res = await put(input);
  expect(res.status).toBe(200);
  return await res.json() as NextNote;
};
const note = async (project = "p") => (await (await call("GET", `/api/projects/${project}`)).json() as ProjectDetail).next_note;
const at = (time: string) => vi.useFakeTimers({ now: new Date(time), toFake: ["Date"] });

describe("leaving a note", () => {
  it("keeps one to a novel and returns it with the novel, which isn't touched", async () => {
    const book = () => ["projects", "chapters"].map((t) => db.raw.prepare(`SELECT * FROM ${t} ORDER BY id`).all());
    const before = book();
    expect(await note()).toBeNull();
    at("2026-02-01T00:00:00Z");
    const first = await save({ body: "  Mara reaches\nthe ferry. ", chapterId: "c", was: null });
    expect(first).toEqual({ chapter_id: "c", body: "Mara reaches\nthe ferry.", updated_at: "2026-02-01T00:00:00.000Z" });
    expect(await note()).toEqual(first);
    at("2026-02-02T00:00:00Z");
    const second = await save({ body: "The storm.", chapterId: "c2", was: first.updated_at });
    expect(second).toEqual({ chapter_id: "c2", body: "The storm.", updated_at: "2026-02-02T00:00:00.000Z" });
    expect(await note()).toEqual(second);
    expect(await note("q")).toBeNull();
    expect((await remove(second.updated_at)).status).toBe(200);
    expect(await note()).toBeNull();
    expect(book()).toEqual(before);
    for (const table of ["daily_words", "writing_activity", "chapter_snapshots"]) {
      expect(db.raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get(), table).toEqual({ n: 0 });
    }
  });

  it("keeps the note's chapter when a change doesn't name one", async () => {
    const first = await save({ body: "One", chapterId: "c", was: null });
    expect(await save({ body: "One, corrected", was: first.updated_at })).toMatchObject({ chapter_id: "c", body: "One, corrected" });
  });

  it("gives every save a new time, even when the clock hasn't moved", async () => {
    at("2026-02-01T00:00:00Z");
    const first = await save({ body: "One", was: null });
    const second = await save({ body: "Two", was: first.updated_at });
    expect(second.updated_at).toBe("2026-02-01T00:00:00.001Z");
    expect((await put({ body: "Three", was: first.updated_at })).status).toBe(409);
  });

  it("brings back a note marked done with the time it was left", async () => {
    at("2026-02-01T00:00:00Z");
    const first = await save({ body: "One", chapterId: "c", was: null });
    at("2026-02-04T00:00:00Z");
    expect((await remove(first.updated_at)).status).toBe(200);
    expect(await save({ body: "One", chapterId: "c", was: null, leftAt: first.updated_at })).toEqual(first);
    expect((await put({ body: "One", was: first.updated_at, leftAt: first.updated_at })).status).toBe(400);
    expect((await put({ body: "One", was: null, leftAt: "2026-02-05T00:00:00.000Z" })).status).toBe(400);
  });

  it("refuses an empty, overlong or malformed note", async () => {
    const good = { body: "x", was: null };
    for (const input of [
      null, [], { was: null }, { ...good, body: " \n " }, { ...good, body: 5 }, { ...good, body: "x".repeat(MAX_NEXT_NOTE_CHARS + 1) },
      { body: "x" }, { ...good, was: "yesterday" }, { ...good, was: 5 }, { ...good, chapterId: 5 }, { ...good, leftAt: "soon" },
    ]) expect((await put(input)).status, JSON.stringify(input)).toBe(400);
    expect((await call("DELETE", "/api/projects/p/next-note", {})).status).toBe(400);
    expect(await note()).toBeNull();
    await save({ ...good, body: "x".repeat(MAX_NEXT_NOTE_CHARS) });
  });
});

describe("two devices at once", () => {
  it("lets one of two first notes in and gives the other the note that won", async () => {
    const answers = await Promise.all([put({ body: "Desk", was: null }), put({ body: "Phone", was: null })]);
    expect(answers.map((r) => r.status).sort()).toEqual([200, 409]);
    const won = await answers.find((r) => r.status === 200)!.json();
    expect(await answers.find((r) => r.status === 409)!.json())
      .toEqual({ error: "This note was changed on another device.", code: "note_changed", next_note: won });
    expect(await note()).toEqual(won);
  });

  it("refuses to change or delete a note another device changed", async () => {
    const first = await save({ body: "First", chapterId: "c", was: null });
    const newer = await save({ body: "From the phone", was: first.updated_at });
    for (const res of [await put({ body: "From the desk", was: first.updated_at }), await remove(first.updated_at), await remove(null)]) {
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ next_note: newer });
    }
    expect(await note()).toEqual(newer);
    expect(await save({ body: "From the desk", was: newer.updated_at })).toMatchObject({ body: "From the desk" });
  });

  it("says when the other device marked it done", async () => {
    const first = await save({ body: "First", was: null });
    expect((await remove(first.updated_at)).status).toBe(200);
    const res = await put({ body: "Changed", was: first.updated_at });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ next_note: null });
    expect((await remove(first.updated_at)).status).toBe(200);
  });

  it("takes the same note again after a lost answer", async () => {
    const first = await save({ body: "First", chapterId: "c", was: null });
    expect(await save({ body: "First", chapterId: "c", was: null })).toEqual(first);
    expect((await put({ body: "First", chapterId: "c2", was: null })).status).toBe(409);
  });
});

describe("the note's chapter", () => {
  it("keeps the note when its chapter is deleted, comes back, or goes for good", async () => {
    const first = await save({ body: "First", chapterId: "c", was: null });
    expect((await call("DELETE", "/api/chapters/c")).status).toBe(200);
    expect(await note()).toEqual(first);
    expect((await call("POST", "/api/chapters/c/restore")).status).toBe(200);
    expect(await note()).toEqual(first);
    db.raw.exec("DELETE FROM chapters WHERE id = 'c'");
    expect(await note()).toEqual({ ...first, chapter_id: null });
    // A device that still has the chapter open can save, without it.
    expect(await save({ body: "Second", chapterId: "c", was: first.updated_at })).toMatchObject({ body: "Second", chapter_id: null });
  });

  it("leaves out another novel's chapter", async () => {
    expect(await save({ body: "First", chapterId: "other", was: null })).toMatchObject({ chapter_id: null });
  });

  it("goes with a deleted novel and comes back with it", async () => {
    const first = await save({ body: "First", chapterId: "c", was: null });
    expect((await call("DELETE", "/api/projects/p")).status).toBe(200);
    expect((await put({ body: "Second", was: first.updated_at })).status).toBe(404);
    expect((await remove(first.updated_at)).status).toBe(404);
    expect((await put({ body: "x", was: null }, "nope")).status).toBe(404);
    expect((await call("POST", "/api/projects/p/restore")).status).toBe(200);
    expect(await note()).toEqual(first);
  });
});

describe("privacy", () => {
  const SECRET = "zanzibar";

  it("stays out of the shelf, review links, milestones, checks, search and the connector", async () => {
    await save({ body: `The ${SECRET} note`, chapterId: "c", was: null });
    const token = "a".repeat(64);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
    const hash = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    db.raw.prepare("INSERT INTO project_shares (id, project_id, owner_email, token_hash, created_at) VALUES ('s', 'p', 'writer', ?, ?)").run(hash, ts);
    expect((await call("POST", "/api/projects/p/milestones", { name: "Draft", note: "" })).status).toBe(201);
    expect([...bucket.objects.values()].join("\n")).not.toContain(SECRET);
    for (const path of [`/api/share/${token}`, `/api/share/${token}/chapters/c`, "/api/projects", "/api/chapters/c", "/api/projects/p/structure", "/api/projects/p/milestones"]) {
      const res = await call("GET", path);
      expect(res.status, path).toBe(200);
      expect(await res.text(), path).not.toContain(SECRET);
    }

    checks.chapter.mockResolvedValue({ summary: "", findings: [], entries_checked: [], model: "test", cost_usd: 0, checked_at: ts });
    checks.book.mockResolvedValue({ call: { reservedUsd: 0 }, chapters: 1, words: 3, finish: async () => ({ checked_at: ts }) });
    expect((await call("POST", "/api/chapters/c/check", {})).status).toBe(200);
    const book = await call("POST", "/api/projects/p/check-book", {});
    expect(book.status).toBe(200);
    await book.text();
    expect(checks.chapter).toHaveBeenCalled();
    expect(checks.book).toHaveBeenCalled();
    expect(JSON.stringify([checks.chapter.mock.calls, checks.book.mock.calls])).not.toContain(SECRET);

    const server = createMcpServer(env);
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: "privacy-test", version: "1" });
    await client.connect(clientSide);
    for (const [name, args] of [
      ["list_novels", {}], ["get_outline", { novel_id: "p" }], ["read_chapter", { chapter_id: "c" }],
      ["list_margin_notes", { chapter_id: "c" }], ["list_tasks", { novel_id: "p" }],
    ] as const) {
      const result = await client.callTool({ name, arguments: args });
      expect(result.isError, `${name}: ${JSON.stringify(result.content)}`).toBeFalsy();
      expect(JSON.stringify(result), name).not.toContain(SECRET);
    }
    await client.close();
    await server.close();
  });

  it("never logs the note, even when saving it fails", async () => {
    const logs = (["log", "warn", "error", "info"] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => {}));
    db.raw.exec("CREATE TRIGGER fail_note BEFORE INSERT ON next_notes BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    const res = await put({ body: SECRET, was: null });
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain(SECRET);
    expect(JSON.stringify(logs.map((log) => log.mock.calls))).not.toContain(SECRET);
  });
});

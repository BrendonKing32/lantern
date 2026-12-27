import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_CUT_CHARS, MAX_CUT_NOTE_CHARS, MAX_CUTS } from "../../shared/cuts";
import type { Cut } from "../../shared/types";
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
const uuid = (n: number) => `0f8b3c1e-6a2d-4c55-9e1a-${String(n).padStart(12, "0")}`;
const ID = uuid(1);
const PASSAGE = "  The lamp\n\nwent *out*. ";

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
const create = (input: Record<string, unknown> = {}, project = "p") =>
  call("POST", `/api/projects/${project}/cuts`, { id: ID, chapterId: "c", body: PASSAGE, ...input });
const list = async () => await (await call("GET", "/api/projects/p/cuts")).json() as Cut[];
const count = (table = "cuts") => (db.raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
const at = (time: string) => vi.useFakeTimers({ now: new Date(time), toFake: ["Date"] });

describe("keeping a cut", () => {
  it("keeps the exact passage and changes nothing about the book", async () => {
    const book = () => ["projects", "chapters"].map((t) => db.raw.prepare(`SELECT * FROM ${t} ORDER BY id`).all());
    const before = book();
    const res = await create();
    expect(res.status).toBe(201);
    const cut = await res.json() as Cut;
    expect(cut).toEqual({
      id: ID, project_id: "p", chapter_id: "c", chapter_title: "Chapter 1", body: PASSAGE, word_count: 4,
      note: "", put_back_at: null, created_at: cut.created_at, updated_at: cut.created_at,
    });
    expect(await list()).toEqual([cut]);
    expect(book()).toEqual(before);
    expect(count("daily_words") + count("writing_activity") + count("chapter_snapshots")).toBe(0);
    expect([...bucket.objects]).toEqual([["projects/p/chapters/c.md", "A lantern glows."]]);
  });

  it("lists every cut in the novel, newest first, and no other novel's", async () => {
    at("2026-02-01T00:00:00Z");
    await create();
    at("2026-02-03T00:00:00Z");
    await create({ id: uuid(2), chapterId: "c2" });
    at("2026-02-02T00:00:00Z");
    await create({ id: uuid(3) });
    await create({ id: uuid(4), chapterId: "other" }, "q");
    expect((await list()).map((c) => c.id)).toEqual([uuid(2), uuid(3), ID]);
  });

  it("answers a retry with the first cut, as it is now", async () => {
    const first = await (await create()).json();
    const again = await create({ id: ID.toUpperCase() });
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual(first);
    const noted = await (await call("PATCH", `/api/cuts/${ID}`, { note: "Later" })).json();
    db.raw.exec("UPDATE chapters SET title = 'Renamed' WHERE id = 'c'");
    expect(await (await create()).json()).toEqual(noted);
    expect(count()).toBe(1);
  });

  it("answers a retry after the chapter was deleted, or the novel filled up", async () => {
    await create();
    db.raw.exec(`UPDATE chapters SET deleted_at = '${ts}' WHERE id = 'c'`);
    expect((await create()).status).toBe(200);
    db.raw.exec("DELETE FROM chapters WHERE id = 'c'");
    const res = await create();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id: ID, chapter_id: null, chapter_title: "Chapter 1", body: PASSAGE });
    expect((await create({ body: "Something else" })).status).toBe(409);
    fill(MAX_CUTS - 1);
    expect((await create()).status).toBe(200);
  });

  it("refuses the same id with a different passage, chapter or novel", async () => {
    await create();
    for (const res of [
      await create({ body: `${PASSAGE} ` }),
      await create({ chapterId: "c2" }),
      await create({ chapterId: "other" }, "q"),
      await create({}, "q"),
    ]) {
      expect(res.status).toBe(409);
      const answer = await res.json();
      expect(answer).toMatchObject({ code: "cut_reused" });
      expect(JSON.stringify(answer)).not.toContain("lamp");
    }
    expect(await list()).toHaveLength(1);
    expect(count()).toBe(1);
  });

  it.each([["the same passage", PASSAGE, [200, 201]], ["another passage", "Different.", [201, 409]]])(
    "keeps one cut when two requests with one id arrive together with %s", async (_name, second, statuses) => {
      // Hold both inserts until each request has looked for an earlier cut and found none.
      const prepare = db.prepare;
      const waiting: (() => void)[] = [];
      db.prepare = ((sql: string) => {
        const statement = prepare(sql);
        if (!sql.startsWith("INSERT INTO cuts")) return statement;
        return {
          bind: (...args: unknown[]) => ({
            first: async () => {
              await new Promise<void>((go) => {
                waiting.push(go);
                if (waiting.length === 2) waiting.forEach((f) => f());
              });
              return statement.bind(...args).first();
            },
          }),
        };
      }) as unknown as typeof db.prepare;
      const responses = await Promise.all([create(), create({ body: second })]);
      expect(responses.map((r) => r.status).sort()).toEqual(statuses);
      expect(count()).toBe(1);
    });
});

/** Add n cuts to the novel straight into the database. */
function fill(n: number) {
  db.raw.prepare(`WITH RECURSIVE i(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM i WHERE n < ?)
    INSERT INTO cuts (id, project_id, chapter_title, body, word_count, created_at, updated_at)
    SELECT 'fill' || n, 'p', 'Old', 'x', 1, '${ts}', '${ts}' FROM i`).run(n);
}

describe("limits", () => {
  it("refuses malformed input", async () => {
    for (const input of [{ id: "k" }, { id: undefined }, { chapterId: undefined }, { chapterId: 5 }, { body: undefined }, { body: 5 }, { body: "" }]) {
      expect((await create(input)).status, JSON.stringify(input)).toBe(400);
    }
    for (const input of [null, [], "cut"]) expect((await call("POST", "/api/projects/p/cuts", input)).status).toBe(400);
    expect(count()).toBe(0);
  });

  it("takes 1 to 50,000 characters", async () => {
    expect((await create({ body: "x" })).status).toBe(201);
    // Three bytes a character: the limit counts characters, not bytes.
    expect((await create({ id: uuid(2), body: "“".repeat(MAX_CUT_CHARS) })).status).toBe(201);
    const over = await create({ id: uuid(3), body: "x".repeat(MAX_CUT_CHARS + 1) });
    expect(over.status).toBe(400);
    expect(await over.json()).toEqual({ error: "Select a passage of 50,000 characters or fewer." });
    expect(count()).toBe(2);
  });

  it("takes 2,000 cuts a novel", async () => {
    fill(MAX_CUTS - 1);
    expect((await create()).status).toBe(201);
    const over = await create({ id: uuid(2) });
    expect(over.status).toBe(409);
    expect(await over.json()).toMatchObject({ code: "cuts_full", error: "This novel has 2,000 cuts, the most it can hold. Delete some and try again." });
    expect(count()).toBe(MAX_CUTS);
    // Another novel has its own room, and deleting one makes room here.
    expect((await create({ id: uuid(3), chapterId: "other" }, "q")).status).toBe(201);
    expect((await call("DELETE", `/api/cuts/${ID}`)).status).toBe(200);
    expect((await create({ id: uuid(2) })).status).toBe(201);
  });
});

describe("deleted and other novels' chapters", () => {
  it("refuses a chapter that isn't in the novel, or is in Recently deleted", async () => {
    db.raw.exec(`UPDATE chapters SET deleted_at = '${ts}' WHERE id = 'c2'`);
    for (const chapterId of ["other", "c2", "nope"]) {
      const res = await create({ chapterId });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "That chapter isn't in this novel." });
    }
    expect(count()).toBe(0);
  });

  it("keeps a cut when its chapter goes to Recently deleted, comes back, or is deleted for good", async () => {
    const cut = await (await create()).json();
    expect((await call("DELETE", "/api/chapters/c")).status).toBe(200);
    expect(await list()).toEqual([cut]);
    expect((await call("POST", "/api/chapters/c/restore")).status).toBe(200);
    expect(await list()).toEqual([cut]);
    db.raw.exec("DELETE FROM chapters WHERE id = 'c'");
    expect(await list()).toEqual([{ ...(cut as Cut), chapter_id: null }]);
    expect((await call("PATCH", `/api/cuts/${ID}`, { putBack: true })).status).toBe(200);
  });

  it("hides a deleted novel's cuts on every route until the novel comes back", async () => {
    const cut = await (await create()).json();
    expect((await call("DELETE", "/api/projects/p")).status).toBe(200);
    for (const res of [
      await call("GET", "/api/projects/p/cuts"),
      await create(),
      await create({ id: uuid(2) }),
      await call("PATCH", `/api/cuts/${ID}`, { note: "x" }),
      await call("DELETE", `/api/cuts/${ID}`),
    ]) expect(res.status).toBe(404);
    expect((await call("POST", "/api/projects/p/restore")).status).toBe(200);
    expect(await list()).toEqual([cut]);
    db.raw.exec("DELETE FROM chapters WHERE project_id = 'p'; DELETE FROM projects WHERE id = 'p'");
    expect(count()).toBe(0);
  });

  it("answers 404 for a novel or cut that doesn't exist", async () => {
    expect((await call("GET", "/api/projects/nope/cuts")).status).toBe(404);
    expect((await create({}, "nope")).status).toBe(404);
    expect((await call("PATCH", `/api/cuts/${ID}`, { note: "x" })).status).toBe(404);
    expect((await call("DELETE", `/api/cuts/${ID}`)).status).toBe(404);
  });
});

describe("changing a cut", () => {
  it("edits the note and marks it put back, each without touching the other", async () => {
    at("2026-02-01T00:00:00Z");
    const cut = await (await create()).json() as Cut;
    const patch = async (input: unknown) => {
      const res = await call("PATCH", `/api/cuts/${ID}`, input);
      expect(res.status).toBe(200);
      return res.json();
    };
    at("2026-02-02T00:00:00Z");
    const back = { ...cut, put_back_at: "2026-02-02T00:00:00.000Z", updated_at: "2026-02-02T00:00:00.000Z" };
    expect(await patch({ putBack: true })).toEqual(back);
    at("2026-02-03T00:00:00Z");
    const noted = { ...back, note: "For the ending", updated_at: "2026-02-03T00:00:00.000Z" };
    expect(await patch({ note: "For the ending" })).toEqual(noted);
    expect(await list()).toEqual([noted]);
    expect(await patch({ putBack: false })).toEqual({ ...noted, put_back_at: null });
    expect(await patch({ note: "", putBack: true })).toEqual({ ...back, put_back_at: "2026-02-03T00:00:00.000Z", updated_at: "2026-02-03T00:00:00.000Z" });
  });

  it("refuses an empty or malformed change", async () => {
    await create();
    for (const input of [{}, null, [], { note: 5 }, { note: null }, { note: "x".repeat(MAX_CUT_NOTE_CHARS + 1) }, { putBack: "yes" }, { note: "ok", putBack: null }, { body: "x" }]) {
      expect((await call("PATCH", `/api/cuts/${ID}`, input)).status, JSON.stringify(input)).toBe(400);
    }
    expect((await list())[0]).toMatchObject({ note: "", put_back_at: null, body: PASSAGE });
    expect((await call("PATCH", `/api/cuts/${ID}`, { note: "x".repeat(MAX_CUT_NOTE_CHARS) })).status).toBe(200);
  });

  it("deletes one for good", async () => {
    await create();
    await create({ id: uuid(2) });
    const res = await call("DELETE", `/api/cuts/${ID}`);
    expect(await res.json()).toEqual({ ok: true });
    expect((await list()).map((c) => c.id)).toEqual([uuid(2)]);
    expect((await call("DELETE", `/api/cuts/${ID}`)).status).toBe(404);
  });
});

describe("privacy", () => {
  const SECRET = "zanzibar";

  it("stays out of review links, milestones, Claude checks and the connector", async () => {
    await create({ body: `The ${SECRET} passage.` });
    await call("PATCH", `/api/cuts/${ID}`, { note: `A ${SECRET} note` });
    const token = "a".repeat(64);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
    const hash = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    db.raw.prepare("INSERT INTO project_shares (id, project_id, owner_email, token_hash, created_at) VALUES ('s', 'p', 'writer', ?, ?)").run(hash, ts);

    expect((await call("POST", "/api/projects/p/milestones", { name: "Draft", note: "" })).status).toBe(201);
    expect([...bucket.objects.values()].join("\n")).not.toContain(SECRET);
    for (const path of [`/api/share/${token}`, `/api/share/${token}/chapters/c`, "/api/projects", "/api/projects/p", "/api/chapters/c", "/api/projects/p/structure", "/api/projects/p/milestones"]) {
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
    expect((await client.listTools()).tools.filter((t) => /cut/i.test(t.name))).toEqual([]);
    for (const [name, args] of [
      ["get_outline", { novel_id: "p" }], ["read_chapter", { chapter_id: "c" }], ["get_story_guide", { novel_id: "p" }],
      ["list_margin_notes", { chapter_id: "c" }], ["list_tasks", { novel_id: "p" }],
    ] as const) {
      const result = await client.callTool({ name, arguments: args });
      expect(result.isError, `${name}: ${JSON.stringify(result.content)}`).toBeFalsy();
      expect(JSON.stringify(result), name).not.toContain(SECRET);
    }
    const search = await client.callTool({ name: "search_book", arguments: { novel_id: "p", query: SECRET } });
    expect(search.isError).toBeFalsy();
    expect(JSON.stringify(search)).not.toContain("passage.");
    await client.close();
    await server.close();
  });

  it("never logs a cut's text, even when saving it fails", async () => {
    const logs = (["log", "warn", "error", "info"] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => {}));
    await create({ body: SECRET });
    await create({ body: `${SECRET} again` });
    db.raw.exec("CREATE TRIGGER fail_cut BEFORE INSERT ON cuts BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    const res = await create({ id: uuid(2), body: SECRET });
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain(SECRET);
    const logged = logs.flatMap((spy) => spy.mock.calls.flat()).map((v) => (v instanceof Error ? `${v.message}\n${v.stack}` : JSON.stringify(v)));
    expect(logged.join("\n")).toContain("disk full");
    expect(logged.join("\n")).not.toContain(SECRET);
  });
});

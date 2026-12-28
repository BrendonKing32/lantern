import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_THREAD_NAME_CHARS, MAX_THREAD_NOTE_CHARS, MAX_THREADS } from "../../shared/plotThreads";
import type { ChapterSceneLabels, PlotThread, SceneListing, SceneMeta } from "../../shared/types";
import * as schema from "../../src/schemas";
import worker, { type Env } from "../index";
import { createMcpServer } from "../mcp/server";
import { memoryR2, sqliteD1 } from "../testing/d1";

let db: ReturnType<typeof sqliteD1>;
let bucket: ReturnType<typeof memoryR2>;
let env: Env;
const ts = "2026-01-01T00:00:00.000Z";
const later = "2099-01-01T00:00:00.000Z";
const TEXT = "First prose.\n\n***\n\nSecond prose.";

beforeEach(() => {
  db = sqliteD1();
  bucket = memoryR2();
  env = { DB: db, BUCKET: bucket, ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
  db.raw.exec(`
    PRAGMA foreign_keys = ON;
    INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p', 'Book', '${ts}', '${ts}'), ('q', 'Other', '${ts}', '${ts}');
    INSERT INTO chapters (id, project_id, title, position, created_at, updated_at, scenes_version) VALUES
      ('a', 'p', 'One', 0, '${ts}', '${ts}', 0), ('b', 'p', 'Two', 1, '${ts}', '${ts}', 0), ('other', 'q', 'Elsewhere', 0, '${ts}', '${ts}', 0);
  `);
  for (const id of ["a", "b"]) bucket.objects.set(`projects/p/chapters/${id}.md`, "");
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
const ok = async <T>(res: Promise<Response>): Promise<T> => {
  const answer = await res;
  const text = await answer.text();
  expect(answer.ok, text).toBe(true);
  return JSON.parse(text) as T;
};
const thread = (name: string, project = "p", note?: string) => ok<PlotThread>(call("POST", `/api/projects/${project}/threads`, { name, note }));
const threads = (project = "p") => ok<PlotThread[]>(call("GET", `/api/projects/${project}/threads`));
const card = (chapterId: string | null = null, project = "p") => ok<SceneMeta>(call("POST", `/api/projects/${project}/scenes`, { chapterId }));
const patch = (id: string, input: unknown) => call("PATCH", `/api/scenes/${id}`, input);
const listing = () => ok<SceneListing>(call("GET", "/api/projects/p/scenes"));
const listed = async (id: string) => (await listing()).scenes.find((s) => s.id === id)!;
const tags = (id: string) => db.raw.prepare("SELECT thread_id AS id, resolves FROM scene_threads WHERE scene_id = ? ORDER BY thread_id").all(id).map((r) => ({ ...r }));
const count = (table: string) => (db.raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
/** Run `interfere` after the next card change has made its checks, just before it writes. */
const beforeWrite = (interfere: () => void) => {
  const batch = db.batch;
  db.batch = async (statements) => {
    db.batch = batch;
    interfere();
    return batch(statements);
  };
};

describe("a novel's threads", () => {
  it("adds them at the end, lists them in order, and passes the client's checks", async () => {
    expect(await threads()).toEqual([]);
    const debt = await thread("  The   debt ", "p", "Owed to Tom.");
    expect(debt).toEqual({ id: debt.id, project_id: "p", name: "The debt", note: "Owed to Tom.", position: 0, created_at: debt.created_at, updated_at: debt.created_at });
    const love = await thread("Mara and Tom");
    await thread("The debt", "q");
    const list = await threads();
    expect(list).toEqual([debt, love]);
    expect(love).toMatchObject({ position: 1, note: "" });
    expect(list.map((t) => schema.plotThread(t, "thread"))).toEqual(list);
  });

  it("refuses a missing, long or malformed name or note", async () => {
    for (const input of [{}, null, [], { name: "  " }, { name: 5 }, { name: "x".repeat(MAX_THREAD_NAME_CHARS + 1) }, { name: "ok", note: 5 }, { name: "ok", note: null }, { name: "ok", note: "x".repeat(MAX_THREAD_NOTE_CHARS + 1) }]) {
      expect((await call("POST", "/api/projects/p/threads", input)).status, JSON.stringify(input)).toBe(400);
    }
    expect(count("plot_threads")).toBe(0);
    await thread("x".repeat(MAX_THREAD_NAME_CHARS), "p", "x".repeat(MAX_THREAD_NOTE_CHARS));
  });

  it("keeps names unique ignoring case, beyond A to Z too", async () => {
    await thread("The debt");
    const elise = await thread("Élise");
    for (const name of ["the DEBT", "élise"]) {
      const res = await call("POST", "/api/projects/p/threads", { name });
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ code: "name_taken" });
      expect((await call("PATCH", `/api/threads/${(await threads())[name === "élise" ? 0 : 1].id}`, { name })).status).toBe(409);
    }
    // A thread can change the case of its own name.
    expect(await ok(call("PATCH", `/api/threads/${elise.id}`, { name: "ÉLISE" }))).toMatchObject({ name: "ÉLISE" });
    expect(count("plot_threads")).toBe(2);
  });

  it("holds 50 threads", async () => {
    const add = db.raw.prepare("INSERT INTO plot_threads (id, project_id, name, position, created_at, updated_at) VALUES (?, 'p', ?, ?, '', '')");
    for (let i = 1; i < MAX_THREADS; i++) add.run(`t${i}`, `Thread ${i}`, i);
    // Two at once: only one fits, whichever request looked first.
    const results = await Promise.all(["Last", "One too many"].map((name) => call("POST", "/api/projects/p/threads", { name })));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await results.find((r) => r.status === 409)!.json()).toMatchObject({ code: "threads_full" });
    expect(count("plot_threads")).toBe(MAX_THREADS);
  });

  it("makes one thread when two requests add the same name together", async () => {
    const results = await Promise.all(["The debt", "THE DEBT"].map((name) => call("POST", "/api/projects/p/threads", { name })));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await results.find((r) => r.status === 409)!.json()).toMatchObject({ code: "name_taken" });
    expect(count("plot_threads")).toBe(1);
  });

  it("changes a name and note, each without touching the other", async () => {
    const debt = await thread("The debt", "p", "Owed.");
    expect(await ok(call("PATCH", `/api/threads/${debt.id}`, { name: "The loan" }))).toMatchObject({ name: "The loan", note: "Owed.", position: 0 });
    expect(await ok(call("PATCH", `/api/threads/${debt.id}`, { note: "" }))).toMatchObject({ name: "The loan", note: "" });
    for (const input of [{}, null, { name: "" }, { note: 1 }, { position: 4 }]) {
      expect((await call("PATCH", `/api/threads/${debt.id}`, input)).status, JSON.stringify(input)).toBe(400);
    }
    expect((await call("PATCH", "/api/threads/missing", { name: "x" })).status).toBe(404);
  });

  it("reorders only a list that names every thread once", async () => {
    const [a, b, c] = [await thread("A"), await thread("B"), await thread("C")];
    const foreign = await thread("D", "q");
    const order = (ids: unknown) => call("PUT", "/api/projects/p/threads/order", { ids });
    for (const ids of [[a.id, b.id], [a.id, b.id, b.id], [a.id, b.id, foreign.id], [a.id, b.id, c.id, foreign.id], []]) {
      expect((await order(ids)).status).toBe(409);
    }
    for (const ids of [undefined, "x", [1, 2, 3]]) expect((await order(ids)).status).toBe(400);
    expect((await threads()).map((t) => t.name)).toEqual(["A", "B", "C"]);
    expect(await ok(order([c.id, a.id, b.id]))).toEqual({ ok: true });
    expect((await threads()).map((t) => [t.name, t.position])).toEqual([["C", 0], ["A", 1], ["B", 2]]);
    expect(await threads("q")).toEqual([foreign]);
  });

  it("goes with a deleted novel, and is out of reach while the novel is in Recently deleted", async () => {
    const debt = await thread("The debt");
    db.raw.exec(`UPDATE projects SET deleted_at = '${ts}' WHERE id = 'p'`);
    for (const [method, path, input] of [
      ["GET", "/api/projects/p/threads", undefined], ["POST", "/api/projects/p/threads", { name: "New" }],
      ["PUT", "/api/projects/p/threads/order", { ids: [debt.id] }], ["PATCH", `/api/threads/${debt.id}`, { name: "x" }],
      ["DELETE", `/api/threads/${debt.id}`, undefined],
    ] as const) expect((await call(method, path, input)).status, `${method} ${path}`).toBe(404);
    expect(count("plot_threads")).toBe(1);
    db.raw.exec("DELETE FROM chapters WHERE project_id = 'p'; DELETE FROM projects WHERE id = 'p'");
    expect(count("plot_threads")).toBe(0);
  });
});

describe("a card's threads", () => {
  it("saves the card's whole list, and returns it in thread order everywhere", async () => {
    const [debt, love] = [await thread("The debt"), await thread("Mara and Tom")];
    const scene = await card("a");
    expect(scene.threads).toEqual([]);
    const both = [{ id: debt.id, resolves: false }, { id: love.id, resolves: true }];
    expect(await ok(patch(scene.id, { threads: [...both].reverse() }))).toMatchObject({ threads: both });
    expect((await listed(scene.id)).threads).toEqual(both);
    const labels = await ok<ChapterSceneLabels>(call("GET", "/api/chapters/a/scene-labels"));
    expect(labels.scenes[0].threads).toEqual(both);
    expect(schema.chapterSceneLabels(labels, "")).toEqual(labels);
    expect(schema.sceneListing(await listing(), "")).toEqual(await listing());

    // Another field alone leaves them; a shorter list replaces them; an empty one clears them.
    expect(await ok(patch(scene.id, { title: "The ferry" }))).toMatchObject({ title: "The ferry", threads: both });
    expect(await ok(patch(scene.id, { threads: [{ id: love.id, resolves: false }] }))).toMatchObject({ threads: [{ id: love.id, resolves: false }] });
    expect(await ok(patch(scene.id, { threads: [] }))).toMatchObject({ title: "The ferry", threads: [] });
    expect(count("scene_threads")).toBe(0);
  });

  it("refuses another novel's thread, a missing one and a malformed list, changing nothing", async () => {
    const [mine, theirs] = [await thread("Mine"), await thread("Theirs", "q")];
    const scene = await card();
    const kept = [{ id: mine.id, resolves: true }];
    await ok(patch(scene.id, { threads: kept }));
    for (const threads of [
      [{ id: theirs.id, resolves: false }], [...kept, { id: theirs.id, resolves: false }], [{ id: "missing", resolves: false }],
      [...kept, ...kept], [{ id: mine.id }], [{ id: mine.id, resolves: 1 }], [mine.id], [null], null, "x", {},
    ]) {
      expect((await patch(scene.id, { title: "Changed", threads })).status, JSON.stringify(threads)).toBe(400);
    }
    expect(await listed(scene.id)).toMatchObject({ title: "New scene", threads: kept });
  });

  it("leaves the tags alone when the card's own update is refused", async () => {
    const [debt, love] = [await thread("The debt"), await thread("Mara and Tom")];
    const scene = await card("a");
    await ok(patch(scene.id, { threads: [{ id: debt.id, resolves: true }] }));
    const before = tags(scene.id);
    const change = { title: "Changed", threads: [{ id: love.id, resolves: false }] };

    beforeWrite(() => db.raw.exec(`UPDATE scenes SET chapter_id = 'b' WHERE id = '${scene.id}'`));
    expect((await patch(scene.id, change)).status).toBe(409);
    beforeWrite(() => db.raw.exec(`UPDATE chapters SET moving_until = '${later}' WHERE id = 'b'`));
    expect((await patch(scene.id, change)).status).toBe(423);
    db.raw.exec("UPDATE chapters SET moving_until = NULL");
    expect(tags(scene.id)).toEqual(before);

    // With the clock standing still, the time already on the card can't be taken for this change's.
    vi.useFakeTimers({ now: new Date("2026-06-01T00:00:00Z"), toFake: ["Date"] });
    await ok(patch(scene.id, { summary: "Same moment" }));
    beforeWrite(() => db.raw.exec(`UPDATE scenes SET chapter_id = 'a' WHERE id = '${scene.id}'`));
    expect((await patch(scene.id, change)).status).toBe(409);
    expect(tags(scene.id)).toEqual(before);
    expect(await listed(scene.id)).toMatchObject({ title: "New scene" });
    expect(await ok(patch(scene.id, change))).toMatchObject(change);
  });

  it("refuses the whole change when a thread is deleted as the card is saved", async () => {
    const [debt, love] = [await thread("The debt"), await thread("Mara and Tom")];
    const scene = await card();
    await ok(patch(scene.id, { threads: [{ id: debt.id, resolves: false }] }));
    beforeWrite(() => db.raw.exec(`DELETE FROM plot_threads WHERE id = '${love.id}'`));
    const res = await patch(scene.id, { title: "Changed", threads: [{ id: love.id, resolves: false }] });
    expect(res.status).toBe(409);
    expect(await listed(scene.id)).toMatchObject({ title: "New scene", threads: [{ id: debt.id, resolves: false }] });
  });

  it("clears tags with a deleted card or thread, and keeps the other side", async () => {
    const [debt, love] = [await thread("The debt"), await thread("Mara and Tom")];
    const [one, two] = [await card("a"), await card()];
    const both = [{ id: debt.id, resolves: false }, { id: love.id, resolves: true }];
    for (const s of [one, two]) await ok(patch(s.id, { threads: both }));
    expect(await ok(call("DELETE", `/api/scenes/${one.id}`))).toEqual({ ok: true });
    expect(tags(one.id)).toEqual([]);
    expect(await threads()).toHaveLength(2);
    expect(await ok(call("DELETE", `/api/threads/${debt.id}`))).toEqual({ ok: true });
    expect(await listed(two.id)).toMatchObject({ threads: [{ id: love.id, resolves: true }] });
    expect(count("scene_threads")).toBe(1);
    expect((await call("DELETE", `/api/threads/${debt.id}`)).status).toBe(404);
  });

  it("keeps tags as a card moves between chapters, planned or in the text", async () => {
    const debt = await thread("The debt");
    const carried = [{ id: debt.id, resolves: true }];
    const planned = await card("a");
    expect(await ok(patch(planned.id, { chapter_id: "b", threads: carried }))).toMatchObject({ chapter_id: "b", threads: carried });
    expect(await ok(patch(planned.id, { chapter_id: null }))).toMatchObject({ chapter_id: null, threads: carried });

    await ok(call("PUT", "/api/chapters/a", { content: TEXT, baseVersion: 0 }));
    const words = count("daily_words");
    const inText = await card("a");
    expect(await ok(patch(inText.id, { link: { passage_index: 1 }, threads: carried }))).toMatchObject({ in_text: true, threads: carried });
    const moved = await ok<{ scene: SceneMeta }>(call("POST", `/api/scenes/${inText.id}/move`, { toChapterId: "b", beforePassageIndex: null, baseVersions: { from: 1, to: 0 } }));
    expect(schema.sceneMoveResult(moved, "").scene).toMatchObject({ chapter_id: "b", in_text: true, threads: carried });
    expect(await listed(inText.id)).toMatchObject({ chapter_id: "b", threads: carried });
    expect(count("daily_words")).toBe(words);
  });

  it("changes no chapter text, version, History or daily words", async () => {
    await ok(call("PUT", "/api/chapters/a", { content: TEXT, baseVersion: 0 }));
    const book = () => [
      ...["chapters", "chapter_snapshots", "daily_words", "writing_activity"].map((t) => db.raw.prepare(`SELECT * FROM ${t}`).all()),
      [...bucket.objects],
    ];
    const scene = await card("a");
    await ok(patch(scene.id, { link: { passage_index: 0 } }));
    const before = structuredClone(book());
    const debt = await thread("The debt");
    await ok(patch(scene.id, { threads: [{ id: debt.id, resolves: true }] }));
    await ok(call("PATCH", `/api/threads/${debt.id}`, { note: "Changed" }));
    await ok(call("DELETE", `/api/threads/${debt.id}`));
    expect(book()).toEqual(before);
  });
});

describe("outside planning", () => {
  it("stays out of review links and the book's structure, and connector changes leave the tags alone", async () => {
    await ok(call("PUT", "/api/chapters/a", { content: TEXT, baseVersion: 0 }));
    const SECRET = "zanzibar";
    const secret = await thread(SECRET, "p", `${SECRET} note`);
    const [first, second] = [await card("a"), await card("a")];
    const token = "a".repeat(64);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
    const hash = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    db.raw.prepare("INSERT INTO project_shares (id, project_id, owner_email, token_hash, created_at) VALUES ('s', 'p', 'writer', ?, ?)").run(hash, ts);

    const server = createMcpServer(env, { canWrite: true });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: "threads-test", version: "1" });
    await client.connect(clientSide);
    const tool = async (name: string, args: Record<string, unknown>) => {
      const result = await client.callTool({ name, arguments: args });
      const text = JSON.stringify(result);
      expect(result.isError, `${name}: ${text}`).toBeFalsy();
      return text;
    };
    for (const s of [first, second]) await ok(patch(s.id, { threads: [{ id: secret.id, resolves: true }] }));

    const answers = [
      await tool("get_book_structure", { novel_id: "p" }),
      await tool("create_scene", { novel_id: "p", title: "Made" }),
    ];
    // What these say about the card's threads is in worker/mcp-threads.test.ts.
    const changes = [
      await tool("update_scene", { scene_id: first.id, title: "Renamed" }),
      await tool("link_scene", { scene_id: first.id, chapter_id: "a", passage_index: 0, base_version: 1 }),
      await tool("link_scene", { scene_id: second.id, chapter_id: "a", passage_index: 1, base_version: 1 }),
      await tool("move_scene", { scene_id: second.id, from_chapter_id: "a", from_passage_index: 1, to_chapter_id: "b", before_passage_index: null, base_versions: { from: 1, to: 0 } }),
    ];
    for (const change of changes) {
      expect(change).toContain(SECRET);
      expect(change).not.toContain(secret.id);
    }
    for (const path of [`/api/share/${token}`, `/api/share/${token}/chapters/a`]) answers.push(JSON.stringify(await ok(call("GET", path))));
    for (const answer of answers) {
      expect(answer).not.toContain(SECRET);
      expect(answer).not.toContain("threads");
      expect(answer).not.toContain(secret.id);
    }
    // The connector's changes to a card leave its tags alone.
    for (const s of [first, second]) expect(tags(s.id)).toEqual([{ id: secret.id, resolves: 1 }]);
    await client.close();
    await server.close();
  });
});

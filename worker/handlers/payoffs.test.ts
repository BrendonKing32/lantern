import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_PAYOFF_NAME_CHARS, MAX_PAYOFF_NOTE_CHARS, MAX_PAYOFFS } from "../../shared/payoffs";
import type { ChapterSceneLabels, Payoff, PlotThread, SceneListing, SceneMeta } from "../../shared/types";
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
const item = (name: string, project = "p", note?: string) => ok<Payoff>(call("POST", `/api/projects/${project}/payoffs`, { name, note }));
const items = (project = "p") => ok<Payoff[]>(call("GET", `/api/projects/${project}/payoffs`));
const card = (chapterId: string | null = null, project = "p") => ok<SceneMeta>(call("POST", `/api/projects/${project}/scenes`, { chapterId }));
const patch = (id: string, input: unknown) => call("PATCH", `/api/scenes/${id}`, input);
const listing = () => ok<SceneListing>(call("GET", "/api/projects/p/scenes"));
const listed = async (id: string) => (await listing()).scenes.find((s) => s.id === id)!;
const marks = (id: string) => db.raw.prepare("SELECT payoff_id AS id, role FROM scene_payoffs WHERE scene_id = ? ORDER BY payoff_id").all(id).map((r) => ({ ...r }));
const byId = <T extends { id: string }>(list: T[]) => [...list].sort((a, b) => a.id < b.id ? -1 : 1);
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

describe("a novel's plants and payoffs", () => {
  it("adds them, lists them oldest first, and passes the client's checks", async () => {
    vi.useFakeTimers({ now: new Date("2026-06-01T00:00:00Z"), toFake: ["Date"] });
    expect(await items()).toEqual([]);
    const key = await item("  The   key ", "p", "Under the lamp.");
    expect(key).toEqual({ id: key.id, project_id: "p", name: "The key", note: "Under the lamp.", left_open: false, created_at: key.created_at, updated_at: key.created_at });
    vi.setSystemTime(new Date("2026-06-01T00:00:01Z"));
    const lie = await item("Tom's lie");
    await item("The key", "q");
    const list = await items();
    expect(list).toEqual([key, lie]);
    expect(list.map((entry) => schema.payoff(entry, "payoff"))).toEqual(list);
  });

  it("refuses a missing, long or malformed name or note", async () => {
    for (const input of [{}, null, [], { name: "  " }, { name: 5 }, { name: "x".repeat(MAX_PAYOFF_NAME_CHARS + 1) }, { name: "ok", note: 5 }, { name: "ok", note: null }, { name: "ok", note: "x".repeat(MAX_PAYOFF_NOTE_CHARS + 1) }]) {
      expect((await call("POST", "/api/projects/p/payoffs", input)).status, JSON.stringify(input)).toBe(400);
    }
    expect(count("payoffs")).toBe(0);
    await item("x".repeat(MAX_PAYOFF_NAME_CHARS), "p", "x".repeat(MAX_PAYOFF_NOTE_CHARS));
  });

  it("keeps names unique ignoring case, beyond A to Z too", async () => {
    const key = await item("The key");
    const elise = await item("Élise");
    for (const [name, other] of [["the KEY", elise], ["élise", key]] as const) {
      const res = await call("POST", "/api/projects/p/payoffs", { name });
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ code: "name_taken" });
      expect((await call("PATCH", `/api/payoffs/${other.id}`, { name })).status).toBe(409);
    }
    expect(await ok(call("PATCH", `/api/payoffs/${elise.id}`, { name: "ÉLISE" }))).toMatchObject({ name: "ÉLISE" });
    expect(count("payoffs")).toBe(2);
  });

  it("holds 200, and makes one when two requests add the same name together", async () => {
    const same = await Promise.all(["The key", "THE KEY"].map((name) => call("POST", "/api/projects/p/payoffs", { name })));
    expect(same.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await same.find((r) => r.status === 409)!.json()).toMatchObject({ code: "name_taken" });
    const add = db.raw.prepare("INSERT INTO payoffs (id, project_id, name, created_at, updated_at) VALUES (?, 'p', ?, '', '')");
    for (let i = 2; i < MAX_PAYOFFS; i++) add.run(`k${i}`, `Clue ${i}`);
    const results = await Promise.all(["Last", "One too many"].map((name) => call("POST", "/api/projects/p/payoffs", { name })));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await results.find((r) => r.status === 409)!.json()).toMatchObject({ code: "payoffs_full" });
    expect(count("payoffs")).toBe(MAX_PAYOFFS);
  });

  it("changes a name, a note and whether it's left open, each without touching the others", async () => {
    const key = await item("The key", "p", "Brass.");
    const change = (input: unknown) => call("PATCH", `/api/payoffs/${key.id}`, input);
    expect(await ok(change({ name: "The lamp key" }))).toMatchObject({ name: "The lamp key", note: "Brass.", left_open: false });
    expect(await ok(change({ left_open: true }))).toMatchObject({ name: "The lamp key", note: "Brass.", left_open: true });
    expect(await ok(change({ note: "" }))).toMatchObject({ name: "The lamp key", note: "", left_open: true });
    expect(await ok(change({ left_open: false }))).toMatchObject({ left_open: false });
    for (const input of [{}, null, { name: "" }, { note: 1 }, { left_open: 1 }, { left_open: null }, { position: 4 }]) {
      expect((await change(input)).status, JSON.stringify(input)).toBe(400);
    }
    expect((await call("PATCH", "/api/payoffs/missing", { name: "x" })).status).toBe(404);
  });

  it("goes with a deleted novel, and is out of reach while the novel is in Recently deleted", async () => {
    const key = await item("The key");
    db.raw.exec(`UPDATE projects SET deleted_at = '${ts}' WHERE id = 'p'`);
    for (const [method, path, input] of [
      ["GET", "/api/projects/p/payoffs", undefined], ["POST", "/api/projects/p/payoffs", { name: "New" }],
      ["PATCH", `/api/payoffs/${key.id}`, { name: "x" }], ["DELETE", `/api/payoffs/${key.id}`, undefined],
    ] as const) expect((await call(method, path, input)).status, `${method} ${path}`).toBe(404);
    expect(count("payoffs")).toBe(1);
    db.raw.exec("DELETE FROM chapters WHERE project_id = 'p'; DELETE FROM projects WHERE id = 'p'");
    expect(count("payoffs")).toBe(0);
  });
});

describe("a card's plants and payoffs", () => {
  it("saves the card's whole list, one role for each item, and returns it everywhere", async () => {
    const [key, lie] = [await item("The key"), await item("Tom's lie")];
    const scene = await card("a");
    expect(scene.payoffs).toEqual([]);
    const both = byId([{ id: key.id, role: "plant" }, { id: lie.id, role: "pay" }]);
    const saved = await ok<SceneMeta>(patch(scene.id, { payoffs: both }));
    expect(byId(saved.payoffs)).toEqual(both);
    expect((await listed(scene.id)).payoffs).toEqual(saved.payoffs);
    const labels = await ok<ChapterSceneLabels>(call("GET", "/api/chapters/a/scene-labels"));
    expect(labels.scenes[0].payoffs).toEqual(saved.payoffs);
    expect(schema.chapterSceneLabels(labels, "")).toEqual(labels);

    // Another field alone leaves them; a shorter list replaces them; an empty one clears them.
    expect(await ok(patch(scene.id, { title: "The ferry" }))).toMatchObject({ title: "The ferry", payoffs: saved.payoffs });
    expect(await ok(patch(scene.id, { payoffs: [{ id: key.id, role: "remind" }] }))).toMatchObject({ payoffs: [{ id: key.id, role: "remind" }] });
    expect(await ok(patch(scene.id, { payoffs: [] }))).toMatchObject({ title: "The ferry", payoffs: [] });
    expect(count("scene_payoffs")).toBe(0);
  });

  it("refuses another novel's item, a missing one and a malformed list, changing nothing", async () => {
    const [mine, theirs] = [await item("Mine"), await item("Theirs", "q")];
    const scene = await card();
    const kept = [{ id: mine.id, role: "pay" }];
    await ok(patch(scene.id, { payoffs: kept }));
    for (const payoffs of [
      [{ id: theirs.id, role: "plant" }], [...kept, { id: theirs.id, role: "plant" }], [{ id: "missing", role: "plant" }],
      [...kept, ...kept], [...kept, { id: mine.id, role: "plant" }], [{ id: mine.id }], [{ id: mine.id, role: "hint" }], [mine.id], [null], null, "x", {},
    ]) {
      expect((await patch(scene.id, { title: "Changed", payoffs })).status, JSON.stringify(payoffs)).toBe(400);
    }
    expect(await listed(scene.id)).toMatchObject({ title: "New scene", payoffs: kept });
  });

  it("saves threads and payoffs together, and neither when one of them is refused", async () => {
    const debt = await ok<PlotThread>(call("POST", "/api/projects/p/threads", { name: "The debt" }));
    const key = await item("The key");
    const scene = await card("a");
    const first = { threads: [{ id: debt.id, resolves: true }], payoffs: [{ id: key.id, role: "plant" }] };
    expect(await ok(patch(scene.id, { title: "Both", ...first }))).toMatchObject({ title: "Both", ...first });
    // Each alone leaves the other.
    expect(await ok(patch(scene.id, { threads: [] }))).toMatchObject({ threads: [], payoffs: first.payoffs });
    expect(await ok(patch(scene.id, { threads: first.threads, payoffs: [] }))).toMatchObject({ threads: first.threads, payoffs: [] });
    await ok(patch(scene.id, first));

    const change = { title: "Changed", threads: [{ id: debt.id, resolves: false }], payoffs: [{ id: key.id, role: "pay" }] };
    expect((await patch(scene.id, { ...change, payoffs: [{ id: "missing", role: "pay" }] })).status).toBe(400);
    expect((await patch(scene.id, { ...change, threads: [{ id: "missing", resolves: false }] })).status).toBe(400);
    expect(await listed(scene.id)).toMatchObject({ title: "Both", ...first });
    // An item or a thread deleted as the card is saved refuses the rest too.
    beforeWrite(() => db.raw.exec(`DELETE FROM payoffs WHERE id = '${key.id}'`));
    expect((await patch(scene.id, change)).status).toBe(409);
    expect(await listed(scene.id)).toMatchObject({ title: "Both", threads: first.threads, payoffs: [] });
    const lamp = await item("The lamp");
    beforeWrite(() => db.raw.exec(`DELETE FROM plot_threads WHERE id = '${debt.id}'`));
    expect((await patch(scene.id, { ...change, payoffs: [{ id: lamp.id, role: "pay" }] })).status).toBe(409);
    expect(await listed(scene.id)).toMatchObject({ title: "Both", threads: [], payoffs: [] });
  });

  it("leaves the marks alone when the card's own update is refused", async () => {
    const [key, lie] = [await item("The key"), await item("Tom's lie")];
    const scene = await card("a");
    await ok(patch(scene.id, { payoffs: [{ id: key.id, role: "plant" }] }));
    const before = marks(scene.id);
    const change = { title: "Changed", payoffs: [{ id: lie.id, role: "pay" }] };

    beforeWrite(() => db.raw.exec(`UPDATE scenes SET chapter_id = 'b' WHERE id = '${scene.id}'`));
    expect((await patch(scene.id, change)).status).toBe(409);
    beforeWrite(() => db.raw.exec(`UPDATE chapters SET moving_until = '${later}' WHERE id = 'b'`));
    expect((await patch(scene.id, change)).status).toBe(423);
    db.raw.exec("UPDATE chapters SET moving_until = NULL");
    expect(marks(scene.id)).toEqual(before);

    // With the clock standing still, the time already on the card can't be taken for this change's.
    vi.useFakeTimers({ now: new Date("2026-06-01T00:00:00Z"), toFake: ["Date"] });
    await ok(patch(scene.id, { summary: "Same moment" }));
    beforeWrite(() => db.raw.exec(`UPDATE scenes SET chapter_id = 'a' WHERE id = '${scene.id}'`));
    expect((await patch(scene.id, change)).status).toBe(409);
    expect(marks(scene.id)).toEqual(before);
    expect(await ok(patch(scene.id, change))).toMatchObject(change);
  });

  it("clears marks with a deleted card or item, and keeps the other side", async () => {
    const [key, lie] = [await item("The key"), await item("Tom's lie")];
    const [one, two] = [await card("a"), await card()];
    for (const s of [one, two]) await ok(patch(s.id, { payoffs: [{ id: key.id, role: "plant" }, { id: lie.id, role: "pay" }] }));
    expect(await ok(call("DELETE", `/api/scenes/${one.id}`))).toEqual({ ok: true });
    expect(marks(one.id)).toEqual([]);
    expect(await items()).toHaveLength(2);
    expect(await ok(call("DELETE", `/api/payoffs/${key.id}`))).toEqual({ ok: true });
    expect(await listed(two.id)).toMatchObject({ payoffs: [{ id: lie.id, role: "pay" }] });
    expect(count("scene_payoffs")).toBe(1);
    expect((await call("DELETE", `/api/payoffs/${key.id}`)).status).toBe(404);
  });

  it("keeps marks as a card moves between chapters, planned or in the text", async () => {
    const key = await item("The key");
    const carried = [{ id: key.id, role: "plant" }];
    const planned = await card("a");
    expect(await ok(patch(planned.id, { chapter_id: "b", payoffs: carried }))).toMatchObject({ chapter_id: "b", payoffs: carried });
    expect(await ok(patch(planned.id, { chapter_id: null }))).toMatchObject({ chapter_id: null, payoffs: carried });

    await ok(call("PUT", "/api/chapters/a", { content: TEXT, baseVersion: 0 }));
    const inText = await card("a");
    expect(await ok(patch(inText.id, { link: { passage_index: 1 }, payoffs: carried }))).toMatchObject({ in_text: true, payoffs: carried });
    const moved = await ok<{ scene: SceneMeta }>(call("POST", `/api/scenes/${inText.id}/move`, { toChapterId: "b", beforePassageIndex: null, baseVersions: { from: 1, to: 0 } }));
    expect(schema.sceneMoveResult(moved, "").scene).toMatchObject({ chapter_id: "b", in_text: true, payoffs: carried });
    expect(await listed(inText.id)).toMatchObject({ chapter_id: "b", payoffs: carried });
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
    const key = await item("The key");
    await ok(patch(scene.id, { payoffs: [{ id: key.id, role: "pay" }] }));
    await ok(call("PATCH", `/api/payoffs/${key.id}`, { note: "Changed", left_open: true }));
    await ok(call("DELETE", `/api/payoffs/${key.id}`));
    expect(book()).toEqual(before);
  });
});

describe("outside planning", () => {
  it("stays out of review links, and the connector names it only on its cards and leaves the marks alone", async () => {
    await ok(call("PUT", "/api/chapters/a", { content: TEXT, baseVersion: 0 }));
    const SECRET = "zanzibar";
    const secret = await item(SECRET, "p", `${SECRET} note`);
    const [first, second] = [await card("a"), await card("a")];
    const token = "a".repeat(64);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
    const hash = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    db.raw.prepare("INSERT INTO project_shares (id, project_id, owner_email, token_hash, created_at) VALUES ('s', 'p', 'writer', ?, ?)").run(hash, ts);

    const server = createMcpServer(env, { canWrite: true });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: "payoffs-test", version: "1" });
    await client.connect(clientSide);
    const tool = async (name: string, args: Record<string, unknown>) => {
      const result = await client.callTool({ name, arguments: args });
      const text = JSON.stringify(result);
      expect(result.isError, `${name}: ${text}`).toBeFalsy();
      return text;
    };
    for (const s of [first, second]) await ok(patch(s.id, { payoffs: [{ id: secret.id, role: "plant" }] }));

    const answers = [
      await tool("get_book_structure", { novel_id: "p" }),
      await tool("create_scene", { novel_id: "p", title: "Made" }),
    ];
    const carrying = [
      await tool("get_outline", { novel_id: "p" }),
      await tool("update_scene", { scene_id: first.id, title: "Renamed" }),
      await tool("link_scene", { scene_id: first.id, chapter_id: "a", passage_index: 0, base_version: 1 }),
      await tool("link_scene", { scene_id: second.id, chapter_id: "a", passage_index: 1, base_version: 1 }),
      await tool("move_scene", { scene_id: second.id, from_chapter_id: "a", from_passage_index: 1, to_chapter_id: "b", before_passage_index: null, base_versions: { from: 1, to: 0 } }),
    ];
    for (const path of [`/api/share/${token}`, `/api/share/${token}/chapters/a`]) answers.push(JSON.stringify(await ok(call("GET", path))));
    for (const answer of answers) {
      expect(answer).not.toContain(SECRET);
      expect(answer).not.toContain("payoffs");
      expect(answer).not.toContain(secret.id);
    }
    // Reading them is step 3 (worker/mcp-payoffs.test.ts). Names only, never ids.
    for (const answer of carrying) {
      expect(answer).toContain(SECRET);
      expect(answer).not.toContain(secret.id);
    }
    // The connector's changes to a card leave its marks alone.
    for (const s of [first, second]) expect(marks(s.id)).toEqual([{ id: secret.id, role: "plant" }]);
    await client.close();
    await server.close();
  });
});

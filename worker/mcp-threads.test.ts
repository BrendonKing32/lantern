import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_THREAD_NOTE_CHARS, MAX_THREADS } from "../shared/plotThreads";
import type { PlotThread, SceneMeta } from "../shared/types";
import worker, { type Env } from "./index";
import { createMcpServer } from "./mcp/server";
import { OUTLINE_NOTE_CHARS } from "./mcp/threads";
import { memoryR2, sqliteD1 } from "./testing/d1";

// Plot threads through the connector, read only (docs/design/plot-threads.md, step 3), against real
// SQLite with Lantern's migrations applied.

const ts = "2026-01-01T00:00:00.000Z";
const OP = "6f1c1f2a-2b0d-4c4e-9a7e-0f3d9b0b6a11";

let db: ReturnType<typeof sqliteD1>;
let env: Env;

beforeEach(async () => {
  db = sqliteD1();
  env = { DB: db, BUCKET: memoryR2(), ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
  db.raw.exec(`
    PRAGMA foreign_keys = ON;
    INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p', 'Book', '${ts}', '${ts}'), ('q', 'Other', '${ts}', '${ts}');
    INSERT INTO chapters (id, project_id, title, position, created_at, updated_at, scenes_version) VALUES
      ('a', 'p', 'One', 0, '${ts}', '${ts}', 0), ('b', 'p', 'Two', 1, '${ts}', '${ts}', 0);
  `);
  await api("PUT", "/api/chapters/a", { content: "First prose.\n\n***\n\nSecond prose.", baseVersion: 0 });
  await api("PUT", "/api/chapters/b", { content: "Third prose.", baseVersion: 0 });
});
afterEach(() => vi.restoreAllMocks());

async function api<T>(method: string, path: string, input?: unknown): Promise<T> {
  const res = await worker.fetch(new Request(`https://lantern.test${path}`, {
    method,
    headers: input === undefined ? {} : { "content-type": "application/json" },
    body: input === undefined ? undefined : JSON.stringify(input),
  }), env);
  const text = await res.text();
  expect(res.ok, text).toBe(true);
  return JSON.parse(text) as T;
}
const thread = (name: string, note = "", project = "p") => api<PlotThread>("POST", `/api/projects/${project}/threads`, { name, note });
const card = (chapterId: string | null = null) => api<SceneMeta>("POST", "/api/projects/p/scenes", { chapterId });
const tag = (id: string, threads: { id: string; resolves: boolean }[]) => api<SceneMeta>("PATCH", `/api/scenes/${id}`, { threads });

async function connect(canWrite = false) {
  const server = createMcpServer(env, { canWrite });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  const client = new Client({ name: "threads-test", version: "1" });
  await client.connect(a);
  return client;
}
type Named = { name: string; resolves: boolean }[];
type OutlineCard = { id: string; threads?: Named };
interface OutlineReply {
  chapters: { id: string; scenes: OutlineCard[] }[];
  unassigned_scenes: OutlineCard[];
  threads: { name: string; note: string; note_truncated?: true; resolved: boolean }[];
}
async function call<T = { threads?: Named }>(name: string, args: Record<string, unknown>, canWrite = true) {
  const result = await (await connect(canWrite)).callTool({ name, arguments: args }) as unknown as
    { isError?: boolean; content: { text: string }[]; structuredContent: { result: T } };
  expect(result.isError, result.content[0].text).toBeFalsy();
  // Both forms of the reply say the same.
  expect(JSON.parse(result.content[0].text)).toEqual(result.structuredContent.result);
  return result.structuredContent.result;
}
/** The outline as a read-only connection gets it. */
const outline = (novel = "p") => call<OutlineReply>("get_outline", { novel_id: novel }, false);

describe("get_outline and plot threads", () => {
  it("lists the novel's threads in the writer's order and names each card's", async () => {
    const [debt, love, spare] = [await thread("The debt", "Owed to Tom."), await thread("Mara and Tom"), await thread("Unused")];
    await thread("Elsewhere", "Another novel's", "q");
    const [first, planned, loose, plain] = [await card("a"), await card("b"), await card(), await card("a")];
    await tag(first.id, [{ id: debt.id, resolves: false }]);
    await tag(planned.id, [{ id: love.id, resolves: true }, { id: debt.id, resolves: false }]);
    await tag(loose.id, [{ id: debt.id, resolves: false }]);
    await api("PUT", "/api/projects/p/threads/order", { ids: [love.id, debt.id, spare.id] });

    const read = await outline();
    expect(read.threads).toEqual([
      { name: "Mara and Tom", note: "", resolved: true },
      { name: "The debt", note: "Owed to Tom.", resolved: false },
      { name: "Unused", note: "", resolved: false },
    ]);
    const [one, two] = read.chapters;
    expect(one.scenes.find((s) => s.id === first.id)!.threads).toEqual([{ name: "The debt", resolves: false }]);
    expect(one.scenes.find((s) => s.id === plain.id)).not.toHaveProperty("threads");
    // A card with several names them in the novel's order.
    expect(two.scenes[0].threads).toEqual([{ name: "Mara and Tom", resolves: true }, { name: "The debt", resolves: false }]);
    expect(read.unassigned_scenes[0].threads).toEqual([{ name: "The debt", resolves: false }]);
    expect(JSON.stringify(read)).not.toContain("Elsewhere");
  });

  it("follows renames, resolving elsewhere and deletion", async () => {
    const debt = await thread("The debt");
    const [first, last] = [await card("a"), await card("b")];
    await tag(first.id, [{ id: debt.id, resolves: false }]);
    await tag(last.id, [{ id: debt.id, resolves: true }]);
    await api("PATCH", `/api/threads/${debt.id}`, { name: "The loan" });
    let read = await outline();
    expect(read.threads).toEqual([{ name: "The loan", note: "", resolved: true }]);
    expect(read.chapters.map((c) => c.scenes[0].threads)).toEqual([[{ name: "The loan", resolves: false }], [{ name: "The loan", resolves: true }]]);
    await api("DELETE", `/api/threads/${debt.id}`);
    read = await outline();
    expect(read.threads).toEqual([]);
    expect(read.chapters.map((c) => c.scenes[0])).toEqual([first, last].map(({ id }) => expect.objectContaining({ id })));
    for (const c of read.chapters) expect(c.scenes[0]).not.toHaveProperty("threads");
  });

  it("gives a novel with no threads an empty list and leaves its cards as they were", async () => {
    await card("a");
    const read = await outline();
    expect(read.threads).toEqual([]);
    expect(read.chapters[0].scenes[0]).not.toHaveProperty("threads");
  });

  it("reads an archived novel's threads", async () => {
    const debt = await thread("The debt");
    const scene = await card("a");
    await tag(scene.id, [{ id: debt.id, resolves: true }]);
    db.raw.prepare("UPDATE projects SET archived_at = ? WHERE id = 'p'").run(ts);
    const read = await outline();
    expect(read.threads).toEqual([{ name: "The debt", note: "", resolved: true }]);
    expect(read.chapters[0].scenes[0].threads).toEqual([{ name: "The debt", resolves: true }]);
  });

  it("keeps notes whole until together they are too long, then cuts only the long ones", async () => {
    const long = "n".repeat(MAX_THREAD_NOTE_CHARS);
    for (let i = 0; i < OUTLINE_NOTE_CHARS / MAX_THREAD_NOTE_CHARS; i++) await thread(`Long ${i}`, long);
    expect((await outline()).threads.every((t) => t.note === long && !("note_truncated" in t))).toBe(true);
    await thread("Short", "Kept whole.");
    const { threads } = await outline();
    expect(threads.at(-1)).toEqual({ name: "Short", note: "Kept whole.", resolved: false });
    const share = Math.floor(OUTLINE_NOTE_CHARS / threads.length);
    expect(threads[0]).toEqual({ name: "Long 0", note: `${"n".repeat(share)}…`, note_truncated: true, resolved: false });
  });

  it("can't be crowded out by the most threads with the longest notes", async () => {
    // Emoji sit across the cut, so a careless one would leave half a character.
    const note = `x${"🕯".repeat(MAX_THREAD_NOTE_CHARS)}`.slice(0, MAX_THREAD_NOTE_CHARS - 1);
    const insert = db.raw.prepare("INSERT INTO plot_threads (id, project_id, name, note, position, created_at, updated_at) VALUES (?, 'p', ?, ?, ?, ?, ?)");
    for (let i = 0; i < MAX_THREADS; i++) insert.run(`t${i}`, `Thread ${i}`, note, i, ts, ts);
    const scene = await card("a");
    await tag(scene.id, [{ id: "t49", resolves: true }]);
    const read = await outline();
    expect(read.threads).toHaveLength(MAX_THREADS);
    expect(read.threads.every((t) => t.note_truncated && !/\p{Surrogate}/u.test(t.note))).toBe(true);
    // Each cut note is its share and an ellipsis.
    expect(read.threads.reduce((sum, t) => sum + t.note.length, 0)).toBeLessThanOrEqual(OUTLINE_NOTE_CHARS + MAX_THREADS);
    expect(read.chapters.map((c) => c.id)).toEqual(["a", "b"]);
    expect(read.chapters[0].scenes[0].threads).toEqual([{ name: "Thread 49", resolves: true }]);
    // The threads come after everything else, so a client that cuts the reply short loses them first.
    expect(Object.keys(read).at(-1)).toBe("threads");
  });
});

describe("the scene tools and plot threads", () => {
  it("names a card's threads in replies as the outline does, and never changes them", async () => {
    const [debt, love] = [await thread("The debt"), await thread("Mara and Tom")];
    const scene = await card("a");
    await tag(scene.id, [{ id: love.id, resolves: true }, { id: debt.id, resolves: false }]);
    const named = [{ name: "The debt", resolves: false }, { name: "Mara and Tom", resolves: true }];
    expect((await outline()).chapters[0].scenes[0].threads).toEqual(named);

    expect((await call("link_scene", { scene_id: scene.id, chapter_id: "a", passage_index: 0, base_version: 1 })).threads).toEqual(named);
    // A client that sends threads anyway changes nothing.
    expect((await call("update_scene", { scene_id: scene.id, title: "Renamed", threads: [] })).threads).toEqual(named);
    const moved = await call<{ scene: OutlineCard }>("move_scene", {
      scene_id: scene.id, from_chapter_id: "a", from_passage_index: 0, to_chapter_id: "b", before_passage_index: null, base_versions: { from: 1, to: 1 },
    });
    expect(moved.scene.threads).toEqual(named);
    expect((await outline()).chapters[1].scenes[0].threads).toEqual(named);

    await tag(scene.id, []);
    expect(await call("update_scene", { scene_id: scene.id, title: "Again" })).not.toHaveProperty("threads");
  });

  it("answers a repeated create_scene from its stored receipt, which has no threads", async () => {
    const args = { novel_id: "p", title: "Made", operation_id: OP };
    const made = await call<OutlineCard>("create_scene", args);
    expect(made).not.toHaveProperty("threads");
    const debt = await thread("The debt");
    await tag(made.id, [{ id: debt.id, resolves: false }]);
    // The first answer comes back unchanged, though the card has a thread by now.
    expect(await call("create_scene", args)).toEqual(made);
    expect((await outline()).unassigned_scenes).toEqual([expect.objectContaining({ id: made.id, threads: [{ name: "The debt", resolves: false }] })]);
  });

  it("has no tool or input that writes a thread", async () => {
    const { tools } = await (await connect(true)).listTools();
    for (const tool of tools) {
      expect(tool.name).not.toMatch(/thread/);
      expect(Object.keys(tool.inputSchema.properties ?? {}).filter((key) => /thread|resolves/.test(key)), tool.name).toEqual([]);
    }
  });

  it("logs no thread name or note", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const secret = await thread("zanzibar", "quicksilver");
    const scene = await card("a");
    await tag(scene.id, [{ id: secret.id, resolves: true }]);
    await outline();
    await call("update_scene", { scene_id: scene.id, title: "Renamed" });
    const lines = JSON.stringify(log.mock.calls);
    expect(lines).toContain("get_outline");
    expect(lines).not.toMatch(/zanzibar|quicksilver/);
  });
});

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_PAYOFF_NOTE_CHARS, MAX_PAYOFFS } from "../shared/payoffs";
import type { Payoff, PayoffRole, SceneMeta } from "../shared/types";
import worker, { type Env } from "./index";
import { createMcpServer } from "./mcp/server";
import { OUTLINE_NOTE_CHARS } from "./mcp/threads";
import { memoryR2, sqliteD1 } from "./testing/d1";

// Plants and payoffs through the connector, read only (docs/design/payoffs.md, step 3), against real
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
const item = (name: string, note = "", project = "p") => api<Payoff>("POST", `/api/projects/${project}/payoffs`, { name, note });
const card = (chapterId: string | null = null) => api<SceneMeta>("POST", "/api/projects/p/scenes", { chapterId });
const mark = (id: string, payoffs: { id: string; role: PayoffRole }[]) => api<SceneMeta>("PATCH", `/api/scenes/${id}`, { payoffs });

async function connect(canWrite = false) {
  const server = createMcpServer(env, { canWrite });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  const client = new Client({ name: "payoffs-test", version: "1" });
  await client.connect(a);
  return client;
}
type Named = { name: string; role: PayoffRole }[];
type OutlineCard = { id: string; payoffs?: Named };
interface OutlineReply {
  chapters: { id: string; scenes: OutlineCard[] }[];
  unassigned_scenes: OutlineCard[];
  payoffs: { name: string; note: string; note_truncated?: true; status: string }[];
  threads: { name: string }[];
}
async function call<T = { payoffs?: Named }>(name: string, args: Record<string, unknown>, canWrite = true) {
  const result = await (await connect(canWrite)).callTool({ name, arguments: args }) as unknown as
    { isError?: boolean; content: { text: string }[]; structuredContent: { result: T } };
  expect(result.isError, result.content[0].text).toBeFalsy();
  // Both forms of the reply say the same.
  expect(JSON.parse(result.content[0].text)).toEqual(result.structuredContent.result);
  return result.structuredContent.result;
}
/** The outline as a read-only connection gets it. */
const outline = (novel = "p") => call<OutlineReply>("get_outline", { novel_id: novel }, false);

describe("get_outline and plants and payoffs", () => {
  it("lists every item with how it stands, by where it first comes, and names each card's marks", async () => {
    const names = ["Spare", "Loose", "Open", "Unpaid", "Unplanted", "Early", "Paid"];
    const ids: Record<string, string> = {};
    for (const name of names) ids[name] = (await item(name, `${name} note`)).id;
    await item("Elsewhere", "Another novel's", "q");
    await api("PATCH", `/api/payoffs/${ids.Open}`, { left_open: true });
    const [first, second, loose, plain] = [await card("a"), await card("b"), await card(), await card("a")];
    const marks = (roles: Record<string, PayoffRole>) => Object.entries(roles).map(([name, role]) => ({ id: ids[name], role }));
    await mark(first.id, marks({ Paid: "plant", Early: "pay" }));
    await mark(second.id, marks({ Paid: "pay", Early: "plant", Unplanted: "remind", Unpaid: "plant", Open: "plant" }));
    await mark(loose.id, marks({ Loose: "plant" }));

    const read = await outline();
    const status = Object.fromEntries(read.payoffs.map((entry) => [entry.name, entry.status]));
    expect(status).toEqual({
      Early: "paid_off_too_soon", Unplanted: "never_planted", Unpaid: "not_paid_off", Open: "left_open",
      Paid: "paid_off", Spare: "not_in_a_scene", Loose: "not_in_a_scene",
    });
    const order = read.payoffs.map(({ name }) => name);
    expect(new Set(order.slice(0, 2))).toEqual(new Set(["Early", "Paid"]));
    expect(order.slice(-2)).toEqual(["Spare", "Loose"]);
    expect(read.payoffs.at(-2)).toEqual({ name: "Spare", note: "Spare note", status: "not_in_a_scene" });

    const [one, two] = read.chapters;
    const on = one.scenes.find((s) => s.id === first.id)!.payoffs!;
    expect(on).toHaveLength(2);
    expect(on).toEqual(expect.arrayContaining([{ name: "Paid", role: "plant" }, { name: "Early", role: "pay" }]));
    expect(one.scenes.find((s) => s.id === plain.id)).not.toHaveProperty("payoffs");
    expect(two.scenes[0].payoffs).toContainEqual({ name: "Unplanted", role: "remind" });
    expect(read.unassigned_scenes[0].payoffs).toEqual([{ name: "Loose", role: "plant" }]);
    const text = JSON.stringify(read);
    for (const hidden of ["Elsewhere", ...Object.values(ids)]) expect(text).not.toContain(hidden);
  });

  it("follows renames, deletion and a chapter moved so that the payoff comes first", async () => {
    const key = await item("The key");
    const [first, last] = [await card("a"), await card("b")];
    await mark(first.id, [{ id: key.id, role: "plant" }]);
    await mark(last.id, [{ id: key.id, role: "pay" }]);
    await api("PATCH", `/api/payoffs/${key.id}`, { name: "The brass key" });
    expect((await outline()).payoffs).toEqual([{ name: "The brass key", note: "", status: "paid_off" }]);
    await call("move_chapter", { chapter_id: "b", before_chapter_id: "a" });
    const moved = await outline();
    expect(moved.payoffs).toEqual([{ name: "The brass key", note: "", status: "paid_off_too_soon" }]);
    expect(moved.chapters.map((c) => c.scenes[0].payoffs)).toEqual([[{ name: "The brass key", role: "pay" }], [{ name: "The brass key", role: "plant" }]]);
    await api("DELETE", `/api/payoffs/${key.id}`);
    const after = await outline();
    expect(after.payoffs).toEqual([]);
    for (const c of after.chapters) expect(c.scenes[0]).not.toHaveProperty("payoffs");
  });

  it("can't be crowded out by the most items with the longest notes, which don't shorten a thread's", async () => {
    const note = `x${"🕯".repeat(MAX_PAYOFF_NOTE_CHARS)}`.slice(0, MAX_PAYOFF_NOTE_CHARS - 1);
    const insert = db.raw.prepare("INSERT INTO payoffs (id, project_id, name, note, created_at, updated_at) VALUES (?, 'p', ?, ?, ?, ?)");
    for (let i = 0; i < MAX_PAYOFFS; i++) insert.run(`k${i}`, `Item ${i}`, note, ts, ts);
    await api("POST", "/api/projects/p/threads", { name: "The debt", note: "n".repeat(2_000) });
    const read = await outline();
    expect(read.payoffs).toHaveLength(MAX_PAYOFFS);
    expect(read.payoffs.every((entry) => entry.note_truncated && !/\p{Surrogate}/u.test(entry.note))).toBe(true);
    expect(read.payoffs.reduce((sum, entry) => sum + entry.note.length, 0)).toBeLessThanOrEqual(OUTLINE_NOTE_CHARS + MAX_PAYOFFS);
    expect(read.threads).toEqual([{ name: "The debt", note: "n".repeat(2_000), resolved: false }]);
    // After the chapters, so a client that cuts the reply short loses these first.
    expect(Object.keys(read).slice(-2)).toEqual(["payoffs", "threads"]);
  });
});

describe("the scene tools and plants and payoffs", () => {
  it("names a card's marks in replies as the outline does, and never changes them", async () => {
    const key = await item("The key");
    const scene = await card("a");
    await mark(scene.id, [{ id: key.id, role: "remind" }]);
    const named = [{ name: "The key", role: "remind" }];
    expect((await call("link_scene", { scene_id: scene.id, chapter_id: "a", passage_index: 0, base_version: 1 })).payoffs).toEqual(named);
    // A client that sends marks anyway changes nothing.
    expect((await call("update_scene", { scene_id: scene.id, title: "Renamed", payoffs: [] })).payoffs).toEqual(named);
    const moved = await call<{ scene: OutlineCard }>("move_scene", {
      scene_id: scene.id, from_chapter_id: "a", from_passage_index: 0, to_chapter_id: "b", before_passage_index: null, base_versions: { from: 1, to: 1 },
    });
    expect(moved.scene.payoffs).toEqual(named);
    expect((await outline()).chapters[1].scenes[0].payoffs).toEqual(named);
    await mark(scene.id, []);
    expect(await call("update_scene", { scene_id: scene.id, title: "Again" })).not.toHaveProperty("payoffs");
  });

  it("answers a repeated create_scene from its stored receipt, which has no marks", async () => {
    const args = { novel_id: "p", title: "Made", operation_id: OP };
    const made = await call<OutlineCard>("create_scene", args);
    expect(made).not.toHaveProperty("payoffs");
    const key = await item("The key");
    await mark(made.id, [{ id: key.id, role: "plant" }]);
    expect(await call("create_scene", args)).toEqual(made);
  });

  it("has no tool or input that writes one, and logs no name or note", async () => {
    const { tools } = await (await connect(true)).listTools();
    for (const tool of tools) {
      expect(tool.name).not.toMatch(/payoff/);
      expect(Object.keys(tool.inputSchema.properties ?? {}).filter((key) => /payoff|role|left_open/.test(key)), tool.name).toEqual([]);
    }
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const secret = await item("zanzibar", "quicksilver");
    const scene = await card("a");
    await mark(scene.id, [{ id: secret.id, role: "plant" }]);
    await outline();
    await call("update_scene", { scene_id: scene.id, title: "Renamed" });
    const lines = JSON.stringify(log.mock.calls);
    expect(lines).toContain("get_outline");
    expect(lines).not.toMatch(/zanzibar|quicksilver/);
  });
});

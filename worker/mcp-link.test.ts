import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeEach, describe, expect, it } from "vitest";
import worker, { type Env } from "./index";
import { createMcpServer } from "./mcp/server";
import { memoryR2, sqliteD1 } from "./testing/d1";

// link_scene against real SQLite with Lantern's migrations applied.

const TS = "2026-01-01T00:00:00.000Z";
const TEXT = "# Chapter\n\nFirst prose.\n\n***\n\nUncarded prose here.\n\n---\n\nLast prose.\n";
let db: ReturnType<typeof sqliteD1>;
let bucket: ReturnType<typeof memoryR2>;
let env: Env;

const request = (method: string, path: string, payload?: unknown) => worker.fetch(new Request(`https://lantern.test${path}`, {
  method, headers: { "content-type": "application/json" }, body: payload === undefined ? undefined : JSON.stringify(payload),
}), env);
const card = async (chapterId: string | null) =>
  (await (await request("POST", "/api/projects/p/scenes", { chapterId })).json() as { id: string }).id;
const sceneRow = (id: string) => db.raw.prepare(
  "SELECT chapter_id, position, status, in_text, anchor_head, anchor_tail, word_count, unlinked_at, unconfirmed FROM scenes WHERE id = ?",
).get(id) as Record<string, unknown>;
const chapterState = (id: string) => ({
  row: db.raw.prepare("SELECT version, word_count FROM chapters WHERE id = ?").get(id),
  text: bucket.objects.get(`projects/p/chapters/${id}.md`),
});

async function connect(canWrite: boolean) {
  const server = createMcpServer(env, { canWrite });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(a);
  return client;
}
async function link(args: Record<string, unknown>) {
  const r = await (await connect(true)).callTool({ name: "link_scene", arguments: args });
  const text = (r as { content: { text: string }[] }).content[0].text;
  return r.isError ? { error: text } : JSON.parse(text);
}

beforeEach(async () => {
  db = sqliteD1();
  bucket = memoryR2();
  env = { DB: db, BUCKET: bucket, ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
  db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p', 'Book', ?, ?)").run(TS, TS);
  for (const [id, position] of [["a", 0], ["b", 1]] as const) {
    db.raw.prepare("INSERT INTO chapters (id, project_id, title, position, created_at, updated_at, scenes_version) VALUES (?, 'p', 'Chapter', ?, ?, ?, 0)")
      .run(id, position, TS, TS);
    bucket.objects.set(`projects/p/chapters/${id}.md`, "");
    expect((await request("PUT", `/api/chapters/${id}`, { content: TEXT, baseVersion: 0, day: "2026-01-01" })).status).toBe(200);
  }
});

describe("link_scene", () => {
  it("ties a planned card to an uncarded passage exactly as the app does", async () => {
    // The same chapter text and cards in two chapters: one linked in the app, one through the connector.
    const appCards = [await card("a"), await card("a"), await card("a")];
    const mcpCards = [await card("b"), await card("b"), await card("b")];
    expect((await request("PATCH", `/api/scenes/${appCards[0]}`, { link: { passage_index: 0 } })).status).toBe(200);
    expect((await request("PATCH", `/api/scenes/${mcpCards[0]}`, { link: { passage_index: 0 } })).status).toBe(200);

    expect((await request("PATCH", `/api/scenes/${appCards[2]}`, { link: { passage_index: 2 } })).status).toBe(200);
    const result = await link({ scene_id: mcpCards[2], chapter_id: "b", passage_index: 2, base_version: 1 });
    expect(result).toMatchObject({ id: mcpCards[2], chapter_id: "b", in_text: true, passage_index: 2, status: "drafted" });

    for (let i = 0; i < 3; i++) {
      const { chapter_id: _a, ...app } = sceneRow(appCards[i]);
      const { chapter_id: _b, ...mcp } = sceneRow(mcpCards[i]);
      expect(mcp).toEqual(app);
    }
    expect(chapterState("b")).toEqual({ ...chapterState("a"), text: TEXT });
    expect(db.raw.prepare("SELECT action, target_id, chapter_id, summary FROM claude_changes").all()).toEqual([
      { action: "link_scene", target_id: mcpCards[2], chapter_id: "b", summary: "Tied the scene “New scene” to a passage" },
    ]);
  });

  it("refuses a stale version, a missing or carded passage, and a card already in the text, changing nothing", async () => {
    const tied = await card("a");
    const planned = await card("a");
    expect((await request("PATCH", `/api/scenes/${tied}`, { link: { passage_index: 0 } })).status).toBe(200);
    const before = { tied: sceneRow(tied), planned: sceneRow(planned), chapter: chapterState("a") };

    expect((await link({ scene_id: planned, chapter_id: "a", passage_index: 1, base_version: 0 })).error)
      .toMatch(/changed since you read it \(it's now version 1\)/);
    expect((await link({ scene_id: planned, chapter_id: "a", passage_index: 9, base_version: 1 })).error).toContain("no passage 9");
    expect((await link({ scene_id: planned, chapter_id: "a", passage_index: 0, base_version: 1 })).error).toContain("already has a scene card");
    expect((await link({ scene_id: tied, chapter_id: "a", passage_index: 1, base_version: 1 })).error).toContain("already tied to a passage");

    expect({ tied: sceneRow(tied), planned: sceneRow(planned), chapter: chapterState("a") }).toEqual(before);
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM claude_changes").get()).toEqual({ n: 0 });
  });

  it("won't move a card from another chapter, or an unassigned one, into this chapter", async () => {
    const elsewhere = await card("b");
    const unassigned = await card(null);
    expect((await link({ scene_id: elsewhere, chapter_id: "a", passage_index: 1, base_version: 1 })).error).toContain("isn't in");
    expect((await link({ scene_id: unassigned, chapter_id: "a", passage_index: 1, base_version: 1 })).error).toContain("isn't in");
    expect(sceneRow(elsewhere)).toMatchObject({ chapter_id: "b", in_text: 0 });
    expect(sceneRow(unassigned)).toMatchObject({ chapter_id: null, in_text: 0 });
  });

  it("refuses when the chapter is saved between the check and the link", async () => {
    const planned = await card("a");
    // The app's link action itself refuses a version other than the one the connector saw.
    const res = await request("PATCH", `/api/scenes/${planned}`, { link: { passage_index: 1, base_version: 0 } });
    expect(res.status).toBe(409);
    expect(sceneRow(planned)).toMatchObject({ in_text: 0 });
  });

  it("is offered only to connections that may edit", async () => {
    expect((await (await connect(false)).listTools()).tools.map((t) => t.name)).not.toContain("link_scene");
    expect((await (await connect(true)).listTools()).tools.map((t) => t.name)).toContain("link_scene");
    const planned = await card("a");
    const refused = await (await connect(false)).callTool({
      name: "link_scene", arguments: { scene_id: planned, chapter_id: "a", passage_index: 1, base_version: 1 },
    });
    expect(refused.isError).toBe(true);
    expect(sceneRow(planned)).toMatchObject({ in_text: 0 });
  });
});

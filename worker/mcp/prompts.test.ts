import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeEach, describe, expect, it } from "vitest";
import type { Env } from "../index";
import { memoryR2, sqliteD1 } from "../testing/d1";
import { PROMPT_NAMES } from "./prompts";
import { createMcpServer } from "./server";

// The repeat-job prompts, against real SQLite with Lantern's migrations applied.

const TS = "2026-11-01T00:00:00.000Z";
let env: Env;
let db: ReturnType<typeof sqliteD1>;

beforeEach(() => {
  db = sqliteD1();
  env = { DB: db, BUCKET: memoryR2(), ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
  for (const id of ["n1", "n2"]) {
    db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)").run(id, `Novel ${id}`, TS, TS);
  }
  db.raw.prepare(
    "INSERT INTO chapters (id, project_id, title, position, word_count, version, created_at, updated_at) VALUES ('c1', 'n1', 'Arrival', 0, 1, 1, ?, ?)",
  ).run(TS, TS);
});

async function connect(canWrite: boolean) {
  const server = createMcpServer(env, { canWrite, email: "author@example.com" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(a);
  return client;
}

const promptText = async (client: Client, name: string, args: Record<string, string> = {}) => {
  const r = await client.getPrompt({ name, arguments: args });
  return r.messages.map((m) => (m.content as { text: string }).text).join("\n");
};

/** Every snake_case word that names a tool on either kind of connection. */
async function toolNames() {
  return new Set((await (await connect(true)).listTools()).tools.map((t) => t.name));
}

describe("repeat-job prompts", () => {
  it("are discoverable with titles, descriptions and arguments on both kinds of connection", async () => {
    for (const canWrite of [false, true]) {
      const { prompts } = await (await connect(canWrite)).listPrompts();
      expect(prompts.map((p) => p.name).sort()).toEqual([...PROMPT_NAMES].sort());
      for (const prompt of prompts) {
        expect(prompt.title).toBeTruthy();
        expect(prompt.description).toBeTruthy();
        expect(prompt.arguments?.every((a) => a.required !== true)).toBe(true);
      }
      expect(prompts.find((p) => p.name === "continuity_pass")?.arguments?.map((a) => a.name)).toEqual(["novel_id", "chapter_id"]);
      expect(prompts.find((p) => p.name === "query_letter_draft")?.arguments?.map((a) => a.name)).toEqual(["novel_id", "recipient_id"]);
    }
  });

  it("name only tools the connection has, and state the draft-only rule before any change", async () => {
    const all = await toolNames();
    for (const canWrite of [false, true]) {
      const client = await connect(canWrite);
      const available = new Set((await client.listTools()).tools.map((t) => t.name));
      for (const name of PROMPT_NAMES) {
        const text = await promptText(client, name, { novel_id: "n1", ...(name.includes("letter") || name.includes("synopsis") ? {} : { chapter_id: "c1" }) });
        const mentioned = [...text.matchAll(/\b[a-z]+(?:_[a-z]+)+\b/g)].map((m) => m[0]).filter((word) => all.has(word));
        expect(mentioned.length).toBeGreaterThan(0);
        for (const tool of mentioned) expect(available, `${name} names ${tool}`).toContain(tool);
        if (canWrite) {
          expect(text).toContain("AI draft");
          expect(text.indexOf("AI draft")).toBeLessThan(text.indexOf("Steps:"));
        } else {
          expect(text).toContain("can read but not change anything");
        }
        expect(text).toContain("continuation");
        expect(text).toContain("private");
      }
    }
  });

  it("keep submissions out of the story and reader feedback private", async () => {
    const client = await connect(true);
    expect(await promptText(client, "query_letter_draft", { novel_id: "n1" })).toMatch(/never treat them as part of the story/);
    expect(await promptText(client, "synopsis_draft", { novel_id: "n1" })).toMatch(/never put them in the synopsis/);
    expect(await promptText(client, "continuity_pass", { chapter_id: "c1" })).toMatch(/Don't use or quote it unless the author asks/);
  });

  it("fill in known ids, explain how to find missing ones, and refuse ids that don't fit", async () => {
    const client = await connect(false);
    const known = await promptText(client, "continuity_pass", { chapter_id: "c1" });
    expect(known).toContain("“Arrival” (chapter_id c1, novel_id n1)");
    const missing = await promptText(client, "scene_card_check", {});
    expect(missing).toContain("call list_novels");
    expect(missing).toContain("call get_outline");
    expect(await promptText(client, "synopsis_draft", {})).toContain("call list_novels");

    await expect(client.getPrompt({ name: "continuity_pass", arguments: { chapter_id: "nope" } })).rejects.toThrow(/Chapter not found/);
    await expect(client.getPrompt({ name: "continuity_pass", arguments: { novel_id: "n2", chapter_id: "c1" } }))
      .rejects.toThrow(/isn't in that novel/);
    await expect(client.getPrompt({ name: "synopsis_draft", arguments: { novel_id: "nope" } })).rejects.toThrow();
  });

  it("change nothing when used", async () => {
    const client = await connect(true);
    for (const name of PROMPT_NAMES) await promptText(client, name, { novel_id: "n1" });
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM claude_changes").get()).toEqual({ n: 0 });
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM claude_drafts").get()).toEqual({ n: 0 });
  });
});

import { beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../mcp/server";
import worker, { type Env } from "../index";
import { memoryR2, sqliteD1 } from "../testing/d1";
import type { BookStructure } from "../../shared/types";

let db: ReturnType<typeof sqliteD1>;
let env: Env;
const ts = "2026-01-01T00:00:00.000Z";

beforeEach(() => {
  db = sqliteD1();
  env = { DB: db, BUCKET: memoryR2(), ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
  db.raw.exec(`INSERT INTO projects (id, title, created_at, updated_at) VALUES
    ('p', 'Book', '${ts}', '${ts}'), ('gone', 'Trashed', '${ts}', '${ts}');
    UPDATE projects SET deleted_at = '${ts}' WHERE id = 'gone';
    INSERT INTO acts (id, project_id, title, position, created_at, updated_at) VALUES ('act', 'p', 'Part One', 0, '${ts}', '${ts}');
    INSERT INTO chapters (id, project_id, title, position, created_at, updated_at, scenes_version, act_id) VALUES
      ('a', 'p', 'Arrival', 0, '${ts}', '${ts}', 0, 'act'), ('b', 'p', 'Storm', 1, '${ts}', '${ts}', 0, NULL);`);
});

const request = (method: string, path: string, payload?: unknown) => worker.fetch(
  new Request(`https://lantern.test${path}`, {
    method, headers: payload === undefined ? {} : { "content-type": "application/json" },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  }), env,
);

describe("POST /api/projects/:id/scenes", () => {
  it("allows no body but rejects malformed JSON", async () => {
    const empty = await request("POST", "/api/projects/p/scenes");
    expect(empty.status).toBe(201);
    const scene = await empty.json() as { chapter_id: string | null };
    expect(scene.chapter_id).toBeNull();

    const malformed = await worker.fetch(new Request("https://lantern.test/api/projects/p/scenes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{",
    }), env);
    expect(malformed.status).toBe(400);
  });
});

describe("GET /api/projects/:id/structure", () => {
  it("measures the saved text and the scene cards", async () => {
    expect((await request("PUT", "/api/chapters/a", { content: "One two three.\n\n***\n\nFour five.", baseVersion: 0 })).status).toBe(200);
    expect((await request("PUT", "/api/chapters/b", { content: "Rain fell.", baseVersion: 0 })).status).toBe(200);
    const created = await (await request("POST", "/api/projects/p/scenes", { chapterId: "a" })).json() as { id: string };
    expect((await request("PATCH", `/api/scenes/${created.id}`, { title: "The quay", link: { passage_index: 1 } })).status).toBe(200);
    await request("POST", "/api/projects/p/scenes", { chapterId: null });

    const res = await request("GET", "/api/projects/p/structure");
    expect(res.status).toBe(200);
    const book = await res.json() as BookStructure;
    expect(book.words).toBe(7);
    expect(book.acts).toEqual([{ id: "act", title: "Part One", words: 5 }]);
    expect(book.chapters.map((c) => [c.id, c.words, c.act_id])).toEqual([["a", 5, "act"], ["b", 2, null]]);
    expect(book.chapters[0].scenes.map((s) => [s.words, s.title])).toEqual([[3, null], [2, "The quay"]]);
    expect(book.unassigned).toBe(1);
    expect(book.status.drafting).toEqual({ chapters: 2, words: 7 });
  });

  it("is 404 for a missing or trashed novel", async () => {
    expect((await request("GET", "/api/projects/gone/structure")).status).toBe(404);
    expect((await request("GET", "/api/projects/nope/structure")).status).toBe(404);
  });

  it("tracks explicitly tagged characters only on matched passages, with a link to the return", async () => {
    await request("PUT", "/api/chapters/a", { content: "Mara left.\n\n***\n\nTime passed slowly.", baseVersion: 0 });
    await request("PUT", "/api/chapters/b", { content: "Mara returned.", baseVersion: 0 });
    const tag = async (chapterId: string | null, fields: Record<string, unknown>) => {
      const card = await (await request("POST", "/api/projects/p/scenes", { chapterId })).json() as { id: string };
      const response = await request("PATCH", `/api/scenes/${card.id}`, fields);
      expect(response.status).toBe(200);
      return response.json();
    };
    expect(await tag("a", { characters: " Mara, mara, Wren ", pov: "Tom", link: { passage_index: 0 } }))
      .toMatchObject({ characters: "Mara, mara, Wren" });
    await tag("b", { characters: "MARA", link: { passage_index: 0 } });
    await tag(null, { characters: "Not written yet" });

    const book = await (await request("GET", "/api/projects/p/structure")).json() as BookStructure;
    const first = { chapter_id: "a", passage_index: 0 };
    const next = { chapter_id: "b", passage_index: 0 };
    expect(book.characters).toEqual([
      { name: "Mara", entry_id: null, scenes: [first, next], longest_gap: { words: 3, next } },
      { name: "Wren", entry_id: null, scenes: [first], longest_gap: null },
    ]);
  });
});

describe("names in the Story Guide", () => {
  it("counts other names as one entry, from the novel's guide and its series', leaving out deleted entries", async () => {
    db.raw.exec(`INSERT INTO series (id, title, position, created_at, updated_at) VALUES ('s', 'Saga', 0, '${ts}', '${ts}');
      INSERT INTO series_books (series_id, project_id, position, added_at) VALUES ('s', 'p', 0, '${ts}');`);
    const mara = await (await request("POST", "/api/projects/p/bible", { kind: "character", name: "Mara Hale", aliases: ["Mara"] })).json() as { id: string };
    const ivo = await (await request("POST", "/api/series/s/entries", { kind: "character", name: "Ivo Brandt", aliases: ["Ivo"] })).json() as { id: string };
    await request("PUT", "/api/chapters/a", { content: "One two.\n\n***\n\nThree four.", baseVersion: 0 });
    for (const [i, fields] of [{ pov: "Mara", characters: "Ivo" }, { pov: "Mara Hale", characters: "Ivo Brandt, ivo" }].entries()) {
      const card = await (await request("POST", "/api/projects/p/scenes", { chapterId: "a" })).json() as { id: string };
      expect((await request("PATCH", `/api/scenes/${card.id}`, { ...fields, link: { passage_index: i } })).status).toBe(200);
    }
    const read = async () => await (await request("GET", "/api/projects/p/structure")).json() as BookStructure;
    let book = await read();
    expect(book.pov.map((r) => [r.name, r.entry_id, r.scenes])).toEqual([["Mara Hale", mara.id, 2]]);
    expect(book.characters.map((c) => [c.name, c.entry_id, c.scenes.length])).toEqual([["Ivo Brandt", ivo.id, 2]]);

    expect((await request("DELETE", `/api/bible/${mara.id}`)).ok).toBe(true);
    book = await read();
    expect(book.pov.map((r) => [r.name, r.entry_id])).toEqual([["Mara", null], ["Mara Hale", null]]);
  });
});

describe("get_book_structure", () => {
  const tool = async (args: Record<string, unknown>) => {
    const server = createMcpServer(env);
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: "test", version: "1" });
    await client.connect(clientSide);
    return await client.callTool({ name: "get_book_structure", arguments: args }) as { isError?: boolean; content: { text: string }[] };
  };

  it("returns the route's numbers, trimmed, with no chapter text", async () => {
    await request("PUT", "/api/chapters/a", { content: "“Come here,” she said.\n\n***\n\nThe sea was grey and cold.", baseVersion: 0 });
    await request("PUT", "/api/chapters/b", { content: "Rain fell on the roof.", baseVersion: 0 });
    const card = await (await request("POST", "/api/projects/p/scenes", { chapterId: "a" })).json() as { id: string };
    await request("PATCH", `/api/scenes/${card.id}`, { title: "The quay", pov: "Mara", location: "Harbour", link: { passage_index: 1 } });

    const route = await (await request("GET", "/api/projects/p/structure")).json() as BookStructure;
    const result = await tool({ novel_id: "p" });
    expect(result.isError).toBeFalsy();
    const out = JSON.parse(result.content[0].text);
    expect(out.words).toBe(route.words);
    expect(out.pov).toEqual(route.pov);
    expect(out.dialogue_words).toBe(2);
    expect(out.chapters.map((c: { words: number }) => c.words)).toEqual(route.chapters.map((c) => c.words));
    expect(Object.keys(out.chapters[0]).sort()).toEqual(
      ["act_id", "dialogue_words", "id", "length", "not_in_text", "revision_status", "scenes", "title", "words"],
    );
    expect(out.chapters[0].scenes[1]).toEqual({
      passage_index: 1, title: "The quay", words: 6, length: null, pov: "Mara", location: "Harbour", status: "drafted", dialogue_words: 0,
    });
    expect(result.content[0].text).not.toContain("The sea was grey");
  });

  it("refuses an unknown or trashed novel", async () => {
    for (const novel_id of ["nope", "gone"]) {
      const result = await tool({ novel_id });
      expect(result.isError).toBe(true);
    }
  });
});

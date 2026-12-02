import { beforeEach, describe, expect, it } from "vitest";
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
});

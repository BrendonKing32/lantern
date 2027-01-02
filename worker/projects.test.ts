import { beforeEach, describe, expect, it, vi } from "vitest";
import worker, { type Env } from "./index";
import { getProject } from "./handlers/projects";
import { sqliteD1, memoryR2 } from "./testing/d1";

let db: ReturnType<typeof sqliteD1>;
let env: Env;
const ts = "2026-01-01T00:00:00.000Z";

beforeEach(() => {
  db = sqliteD1();
  env = { DB: db, BUCKET: memoryR2(), DEV_BYPASS: "true" } as unknown as Env;
  db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p', 'Preserved', ?, ?)").run(ts, ts);
  db.raw.prepare("INSERT INTO chapters (id, project_id, title, position, created_at, updated_at) VALUES ('c', 'p', 'Chapter', 0, ?, ?)").run(ts, ts);
});

function request(path: string, method = "GET", body?: unknown) {
  return worker.fetch(new Request(`https://lantern.test${path}`, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
  }), env);
}

describe("project detail", () => {
  it("reads the project and ordered live outline in one D1 batch", async () => {
    db.raw.exec(`
      UPDATE projects SET target_words = 80000, target_date = '2027-01-01',
        dialect = 'british', archived_at = '${ts}' WHERE id = 'p';
      INSERT INTO projects (id, title, created_at, updated_at) VALUES ('q', 'Other', '${ts}', '${ts}');
      INSERT INTO acts (id, project_id, title, position, created_at, updated_at) VALUES
        ('later', 'p', 'Later', 5, '${ts}', '${ts}'),
        ('earlier', 'p', 'Earlier', 1, '${ts}', '${ts}'),
        ('other', 'q', 'Other', 0, '${ts}', '${ts}');
      UPDATE chapters SET position = 4, act_id = 'later', synopsis = 'A synopsis',
        revision_status = 'revising', word_count = 42, version = 3 WHERE id = 'c';
      INSERT INTO chapters (id, project_id, title, position, created_at, updated_at, deleted_at) VALUES
        ('first', 'p', 'First', 1, '${ts}', '${ts}', NULL),
        ('cut', 'p', 'Cut', 0, '${ts}', '${ts}', '${ts}'),
        ('other', 'q', 'Other', 0, '${ts}', '${ts}', NULL);
    `);
    const batch = vi.spyOn(db, "batch");
    const prepare = vi.spyOn(db, "prepare");

    const res = await getProject(new Request("https://lantern.test/api/projects/p"), env, { id: "p" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      project: {
        id: "p", title: "Preserved", created_at: ts, updated_at: ts,
        target_words: 80000, target_date: "2027-01-01", dialect: "british", archived_at: ts,
      },
      chapters: [
        {
          id: "first", project_id: "p", title: "First", synopsis: "", revision_status: "drafting",
          position: 1, word_count: 0, version: 0, updated_at: ts, act_id: null,
        },
        {
          id: "c", project_id: "p", title: "Chapter", synopsis: "A synopsis", revision_status: "revising",
          position: 4, word_count: 42, version: 3, updated_at: ts, act_id: "later",
        },
      ],
      acts: [
        { id: "earlier", project_id: "p", title: "Earlier", position: 1 },
        { id: "later", project_id: "p", title: "Later", position: 5 },
      ],
      next_note: null,
    });
    expect(batch).toHaveBeenCalledTimes(1);
    expect(batch.mock.calls[0][0]).toHaveLength(4);
    expect(prepare).toHaveBeenCalledTimes(4);
  });

  it("returns empty arrays for a novel without chapters or acts", async () => {
    db.raw.exec("DELETE FROM chapters WHERE project_id = 'p'");
    const res = await request("/api/projects/p");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      project: {
        id: "p", title: "Preserved", created_at: ts, updated_at: ts,
        target_words: null, target_date: null, dialect: "american", archived_at: null,
      },
      chapters: [],
      acts: [],
      next_note: null,
    });
  });

  it.each(["missing", "deleted"])("returns Project not found for a %s novel", async (state) => {
    db.raw.exec(`
      INSERT INTO acts (id, project_id, title, position, created_at, updated_at)
        VALUES ('a', 'p', 'Act', 0, '${ts}', '${ts}');
      UPDATE projects SET deleted_at = '${ts}' WHERE id = 'p';
    `);
    const res = await request(`/api/projects/${state === "missing" ? "absent" : "p"}`);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Project not found" });
  });

  it("keeps the response together if a write completes as the read batch returns", async () => {
    db.raw.exec(`
      INSERT INTO acts (id, project_id, title, position, created_at, updated_at)
        VALUES ('a', 'p', 'Original act', 0, '${ts}', '${ts}');
      UPDATE chapters SET act_id = 'a' WHERE id = 'c';
    `);
    const batch = db.batch.bind(db);
    vi.spyOn(db, "batch").mockImplementationOnce(async (statements) => {
      const result = await batch(statements);
      db.raw.exec(`
        BEGIN;
        UPDATE projects SET title = 'Changed', deleted_at = '${ts}' WHERE id = 'p';
        UPDATE chapters SET title = 'Changed chapter', act_id = NULL WHERE id = 'c';
        DELETE FROM acts WHERE project_id = 'p';
        COMMIT;
      `);
      return result;
    });

    const res = await request("/api/projects/p");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      project: { id: "p", title: "Preserved" },
      chapters: [{ id: "c", title: "Chapter", act_id: "a" }],
      acts: [{ id: "a", title: "Original act" }],
    });
    expect(db.raw.prepare("SELECT title, deleted_at FROM projects WHERE id = 'p'").get())
      .toEqual({ title: "Changed", deleted_at: ts });
    expect((await request("/api/projects/p")).status).toBe(404);
  });
});

describe("project and chapter trash routes", () => {
  it("moves a project to Deleted and restores it with its live chapters", async () => {
    expect((await request("/api/projects/p", "DELETE")).status).toBe(200);
    expect(await (await request("/api/trash/projects")).json()).toEqual([
      expect.objectContaining({ id: "p", title: "Preserved", chapter_count: 1 }),
    ]);

    const restored = await request("/api/projects/p/restore", "POST");
    expect(restored.status).toBe(200);
    expect(await restored.json()).toMatchObject({ id: "p", title: "Preserved", chapter_count: 1 });
    expect(await (await request("/api/trash/projects")).json()).toEqual([]);
  });

  it("moves a chapter to Deleted and restores it at the end of the book", async () => {
    db.raw.prepare("INSERT INTO chapters (id, project_id, title, position, created_at, updated_at) VALUES ('second', 'p', 'Second', 1, ?, ?)").run(ts, ts);
    expect((await request("/api/chapters/c", "DELETE")).status).toBe(200);
    expect(await (await request("/api/projects/p/trash")).json()).toEqual([
      expect.objectContaining({ id: "c", title: "Chapter" }),
    ]);

    const restored = await request("/api/chapters/c/restore", "POST");
    expect(restored.status).toBe(200);
    expect(await restored.json()).toMatchObject({ id: "c", position: 2 });
  });
});

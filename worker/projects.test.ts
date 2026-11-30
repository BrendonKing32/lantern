import { beforeEach, describe, expect, it } from "vitest";
import worker, { type Env } from "./index";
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

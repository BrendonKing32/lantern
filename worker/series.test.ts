import { beforeEach, describe, expect, it } from "vitest";
import worker, { type Env } from "./index";
import type { Series } from "../shared/types";
import { memoryR2, sqliteD1 } from "./testing/d1";

let db: ReturnType<typeof sqliteD1>;
let env: Env;
const ts = "2026-01-01T00:00:00.000Z";

beforeEach(() => {
  db = sqliteD1();
  db.raw.exec("PRAGMA foreign_keys = ON");
  env = { DB: db, BUCKET: memoryR2(), DEV_BYPASS: "true" } as unknown as Env;
  for (const id of ["a", "b", "c", "d"]) {
    db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)").run(id, `Book ${id}`, ts, ts);
    db.raw.prepare("INSERT INTO chapters (id, project_id, title, position, created_at, updated_at) VALUES (?, ?, 'Chapter', 0, ?, ?)")
      .run(`c-${id}`, id, ts, ts);
  }
});

async function call(path: string, method = "GET", body?: unknown) {
  return worker.fetch(new Request(`https://lantern.test${path}`, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
  }), env);
}

async function ok<T = Series[]>(path: string, method = "GET", body?: unknown): Promise<T> {
  const res = await call(path, method, body);
  expect(res.status, await res.clone().text()).toBeLessThan(300);
  return res.json() as Promise<T>;
}

async function newSeries(title: string): Promise<Series> {
  const list = await ok("/api/series", "POST", { title });
  // A new series goes last on the shelf.
  return list[list.length - 1];
}

const join = (projectId: string, seriesId: string | null) => ok(`/api/projects/${projectId}/series`, "PUT", { series_id: seriesId });
const books = async (seriesId: string) => (await ok("/api/series")).find((s) => s.id === seriesId)?.project_ids;

describe("series", () => {
  it("creates series in shelf order, renames and reorders them", async () => {
    const one = await newSeries("  The Lamp Cycle  ");
    const two = await newSeries("");
    let list = await ok("/api/series");
    expect(list.map((s) => s.title)).toEqual(["The Lamp Cycle", "Untitled series"]);
    expect(list.map((s) => s.position)).toEqual([0, 1]);

    list = await ok(`/api/series/${two.id}`, "PATCH", { title: "Second" });
    expect(list.find((s) => s.id === two.id)?.title).toBe("Second");

    list = await ok("/api/series/order", "PUT", { ids: [two.id, one.id] });
    expect(list.map((s) => s.id)).toEqual([two.id, one.id]);

    // The order must name every series exactly once.
    expect((await call("/api/series/order", "PUT", { ids: [two.id] })).status).toBe(409);
    expect((await call("/api/series/order", "PUT", { ids: [two.id, two.id] })).status).toBe(409);
    expect((await call("/api/series/order", "PUT", { ids: [two.id, "nope"] })).status).toBe(409);
    expect((await call("/api/series/order", "PUT", { ids: "x" })).status).toBe(400);
  });

  it("keeps novels in book order, independent of titles and edits", async () => {
    const s = await newSeries("Saga");
    await join("c", s.id);
    await join("a", s.id);
    await join("b", s.id);
    expect(await books(s.id)).toEqual(["c", "a", "b"]);

    // Editing a novel moves it up the shelf, not within its series.
    db.raw.prepare("UPDATE projects SET updated_at = '2027-01-01' WHERE id = 'b'").run();
    expect(await books(s.id)).toEqual(["c", "a", "b"]);

    const list = await ok(`/api/series/${s.id}/books`, "PUT", { project_ids: ["a", "b", "c"] });
    expect(list[0].project_ids).toEqual(["a", "b", "c"]);
    // Reordering touches only the series, never chapters or the novels themselves.
    expect(db.raw.prepare("SELECT updated_at FROM projects WHERE id = 'a'").get()).toEqual({ updated_at: ts });
    expect(db.raw.prepare("SELECT position FROM chapters WHERE id = 'c-a'").get()).toEqual({ position: 0 });

    expect((await call(`/api/series/${s.id}/books`, "PUT", { project_ids: ["a", "b"] })).status).toBe(409);
    expect((await call(`/api/series/${s.id}/books`, "PUT", { project_ids: ["a", "b", "d"] })).status).toBe(409);
    expect(await books(s.id)).toEqual(["a", "b", "c"]);
  });

  it("puts a novel in at most one series and moves it between them", async () => {
    const first = await newSeries("First");
    const second = await newSeries("Second");
    await join("a", first.id);
    await join("b", first.id);
    await join("c", second.id);

    await join("a", second.id);
    expect(await books(first.id)).toEqual(["b"]);
    expect(await books(second.id)).toEqual(["c", "a"]);
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM series_books WHERE project_id = 'a'").get()).toEqual({ n: 1 });

    // Joining the series it's already in leaves its place alone.
    await join("c", second.id);
    expect(await books(second.id)).toEqual(["c", "a"]);

    await join("a", null);
    expect(await books(second.id)).toEqual(["c"]);
    // Taking a novel out of no series is fine too.
    await join("d", null);
  });

  it("checks that the novel and the series exist", async () => {
    const s = await newSeries("Saga");
    expect((await call("/api/projects/nope/series", "PUT", { series_id: s.id })).status).toBe(404);
    expect((await call("/api/projects/a/series", "PUT", { series_id: "nope" })).status).toBe(404);
    expect((await call("/api/projects/a/series", "PUT", { series_id: 7 })).status).toBe(400);
    expect((await call("/api/series/nope", "PATCH", { title: "X" })).status).toBe(404);
    expect((await call("/api/series/nope", "DELETE")).status).toBe(404);
    expect((await call("/api/series/nope/books", "PUT", { project_ids: [] })).status).toBe(404);

    db.raw.prepare("UPDATE projects SET deleted_at = ? WHERE id = 'b'").run(ts);
    expect((await call("/api/projects/b/series", "PUT", { series_id: s.id })).status).toBe(404);
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM series_books").get()).toEqual({ n: 0 });
  });

  it("keeps archived novels in their series", async () => {
    const s = await newSeries("Saga");
    await join("a", s.id);
    await join("b", s.id);
    await ok("/api/projects/a", "PATCH", { archived: true });
    expect(await books(s.id)).toEqual(["a", "b"]);
    await ok(`/api/series/${s.id}/books`, "PUT", { project_ids: ["b", "a"] });
    expect(await books(s.id)).toEqual(["b", "a"]);
  });

  it("hides a deleted novel and brings it back in the same place when restored", async () => {
    const s = await newSeries("Saga");
    for (const id of ["a", "b", "c"]) await join(id, s.id);

    expect((await call("/api/projects/b", "DELETE")).status).toBe(200);
    expect(await books(s.id)).toEqual(["a", "c"]);

    // Rearranging what's shown keeps the deleted novel's place free for it.
    await ok(`/api/series/${s.id}/books`, "PUT", { project_ids: ["c", "a"] });
    expect(await books(s.id)).toEqual(["c", "a"]);
    // A novel joining later goes after every book, the deleted one included.
    await join("d", s.id);

    expect((await call("/api/projects/b/restore", "POST")).status).toBe(200);
    expect(await books(s.id)).toEqual(["c", "b", "a", "d"]);
  });

  it("removes a series and its entries without touching its novels", async () => {
    const s = await newSeries("Saga");
    const other = await newSeries("Other");
    await join("a", s.id);
    await join("b", s.id);
    await join("c", other.id);
    db.raw.prepare("UPDATE projects SET deleted_at = ? WHERE id = 'b'").run(ts);
    db.raw.exec(`
      INSERT INTO series_entries (id, series_id, kind, name, created_at, updated_at) VALUES ('se', '${s.id}', 'character', 'Mara', '${ts}', '${ts}');
      INSERT INTO series_entries (id, series_id, kind, name, created_at, updated_at) VALUES ('keep', '${other.id}', 'place', 'Harbour', '${ts}', '${ts}');
      INSERT INTO bible_entries (id, project_id, kind, name, created_at, updated_at) VALUES ('local', 'a', 'character', 'Mara', '${ts}', '${ts}');
    `);
    await env.BUCKET.put("projects/a/chapters/c-a.md", "Words stay.");

    const list = await ok(`/api/series/${s.id}`, "DELETE");
    expect(list.map((x) => x.id)).toEqual([other.id]);
    expect(db.raw.prepare("SELECT id FROM series_entries").all()).toEqual([{ id: "keep" }]);
    expect(db.raw.prepare("SELECT project_id FROM series_books").all()).toEqual([{ project_id: "c" }]);
    // Novels, the deleted one included, chapters, text and novel Story Guides all remain.
    expect(db.raw.prepare("SELECT id, deleted_at FROM projects WHERE id IN ('a', 'b') ORDER BY id").all())
      .toEqual([{ id: "a", deleted_at: null }, { id: "b", deleted_at: ts }]);
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM chapters WHERE project_id = 'a' AND deleted_at IS NULL").get()).toEqual({ n: 1 });
    expect(db.raw.prepare("SELECT id FROM bible_entries").all()).toEqual([{ id: "local" }]);
    expect(await (await env.BUCKET.get("projects/a/chapters/c-a.md"))!.text()).toBe("Words stay.");

    // Restoring the deleted novel later leaves it outside any series.
    await ok("/api/projects/b/restore", "POST");
    expect((await ok("/api/series")).flatMap((x) => x.project_ids)).toEqual(["c"]);
    expect(db.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });
});

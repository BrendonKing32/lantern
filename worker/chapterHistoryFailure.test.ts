import { describe, expect, it } from "vitest";
import worker, { type Env } from "./index";
import { memoryR2, sqliteD1 } from "./testing/d1";

// snapshotBeforeSave was generalised so letters can share it. A chapter save
// must still behave exactly as before when its History copy can't be written:
// a restore or replacement refuses and leaves the chapter as it was, and the
// writer's own typing (an automatic copy) is still saved.

type Failure = "r2" | "d1";

function setup(failure: Failure) {
  const db = sqliteD1();
  const bucket = memoryR2();
  let failHistory = false;
  const DB = {
    ...db,
    prepare(sql: string) {
      if (failHistory && failure === "d1" && sql.includes("INSERT INTO chapter_snapshots")) {
        const failing = { bind: () => failing, run: async () => { throw new Error("D1 unavailable"); } };
        return failing;
      }
      return db.prepare(sql);
    },
  };
  const env = { DB, BUCKET: bucket, ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
  const timestamp = "2026-01-01T00:00:00.000Z";
  db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p', 'Book', ?, ?)").run(timestamp, timestamp);
  db.raw.prepare("INSERT INTO chapters (id, project_id, title, position, created_at, updated_at) VALUES ('c', 'p', 'Chapter', 0, ?, ?)")
    .run(timestamp, timestamp);
  const request = (method: string, path: string, body?: unknown) => worker.fetch(new Request(`https://lantern.test${path}`, {
    method, headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), env);
  const breakHistory = () => {
    failHistory = true;
    if (failure === "r2") bucket.failPuts = /\/history\//;
  };
  const chapter = async () => await (await request("GET", "/api/chapters/c")).json() as { version: number; content: string; word_count: number };
  const historyRows = () => (db.raw.prepare("SELECT COUNT(*) AS n FROM chapter_snapshots WHERE chapter_id = 'c'").get() as { n: number }).n;
  return { request, breakHistory, chapter, historyRows };
}

describe("chapter saves when History can't be written", () => {
  it.each([
    ["restore", "r2"], ["restore", "d1"], ["replace", "r2"], ["replace", "d1"],
  ] as const)("refuses a %s and leaves the chapter unchanged when the %s write fails", async (snapshot, failure) => {
    const { request, breakHistory, chapter, historyRows } = setup(failure);
    expect((await request("PUT", "/api/chapters/c", { content: "The original text.", baseVersion: 0 })).status).toBe(200);
    const before = await chapter();
    const rowsBefore = historyRows();

    breakHistory();
    const response = await request("PUT", "/api/chapters/c", { content: "Something else entirely.", baseVersion: before.version, snapshot });

    expect(response.status).toBe(500);
    expect(((await response.json()) as { error: string }).error).toMatch(/History|preserve the earlier versions/);
    const after = await chapter();
    expect(after.content).toBe("The original text.");
    expect(after.version).toBe(before.version);
    expect(after.word_count).toBe(before.word_count);
    expect(historyRows()).toBe(rowsBefore);
  });

  it.each(["r2", "d1"] as const)("still saves the writer's own typing when the %s write fails", async (failure) => {
    const { request, breakHistory, chapter } = setup(failure);
    expect((await request("PUT", "/api/chapters/c", { content: "The original text.", baseVersion: 0 })).status).toBe(200);
    const before = await chapter();

    breakHistory();
    const response = await request("PUT", "/api/chapters/c", { content: "The original text, revised.", baseVersion: before.version });

    expect(response.status).toBe(200);
    const after = await chapter();
    expect(after.content).toBe("The original text, revised.");
    expect(after.version).toBe(before.version + 1);
  });
});

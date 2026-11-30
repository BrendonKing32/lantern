import { beforeEach, describe, expect, it } from "vitest";
import worker, { type Env } from "./index";
import { sqliteD1, memoryR2 } from "./testing/d1";

let db: ReturnType<typeof sqliteD1>;
let env: Env;
const ts = "2026-01-10T12:00:00.000Z";

beforeEach(() => {
  db = sqliteD1();
  env = { DB: db, BUCKET: memoryR2(), DEV_BYPASS: "true" } as unknown as Env;
  db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at, target_words) VALUES ('p', 'Book', ?, ?, 100)").run(ts, ts);
  db.raw.prepare("INSERT INTO chapters (id, project_id, title, position, word_count, revision_status, created_at, updated_at) VALUES ('c', 'p', 'Chapter', 0, 40, 'drafting', ?, ?)").run(ts, ts);
});

function request(path: string, method = "GET", body?: unknown) {
  return worker.fetch(new Request(`https://lantern.test${path}`, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
  }), env);
}

describe("writing stats and analytics routes", () => {
  it("sets and clears a daily goal", async () => {
    expect((await request("/api/goal", "PUT", { daily_goal: 500 })).status).toBe(200);
    expect(await (await request("/api/stats?today=2026-01-10")).json()).toMatchObject({ daily_goal: 500 });
    expect((await request("/api/goal", "PUT", { daily_goal: 0 })).status).toBe(400);
    expect((await request("/api/goal", "PUT", { daily_goal: null })).status).toBe(200);
  });

  it("counts revision words toward the streak when enabled", async () => {
    db.raw.prepare("INSERT INTO daily_words (project_id, day, words, revised) VALUES ('p', '2026-01-10', 0, 500)").run();
    expect((await request("/api/streak-revision", "PUT", { streak_counts_revision: true })).status).toBe(200);
    expect(await (await request("/api/stats?today=2026-01-10")).json()).toMatchObject({
      streak_counts_revision: true,
      daily_goal: null,
      streak: 1,
    });
  });

  it("projects remaining work from active writing days", async () => {
    db.raw.prepare("INSERT INTO daily_words (project_id, day, words, revised) VALUES ('p', '2026-01-09', 20, 0)").run();
    db.raw.prepare("INSERT INTO writing_activity (id, project_id, chapter_id, occurred_at, day, local_weekday, local_hour, words, revised) VALUES ('w', 'p', 'c', ?, '2026-01-09', 5, 9, 20, 0)").run(ts);
    const response = await request("/api/projects/p/analytics?today=2026-01-10");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      project_words: 40,
      target_words: 100,
      period_words: 20,
      active_days: 1,
      average_per_active_day: 20,
      projected_date: "2026-01-13",
    });
  });
});

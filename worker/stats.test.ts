import { beforeEach, describe, expect, it } from "vitest";
import type { ProjectAnalytics } from "../shared/types";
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
      deadline_pace: null,
    });
  });

  it("compares the required deadline pace to net writing across all calendar days", async () => {
    db.raw.prepare("UPDATE projects SET target_date = '2026-01-23' WHERE id = 'p'").run();
    db.raw.exec(`INSERT INTO daily_words (project_id, day, words, revised) VALUES
      ('p', '2026-01-09', 60, 120), ('p', '2026-01-10', -15, 30);`);
    const pace = async (date: string) => {
      const data = await (await request(`/api/projects/p/analytics?today=${date}`)).json() as ProjectAnalytics;
      return data.deadline_pace;
    };
    expect(await pace("2026-01-10")).toEqual({ days: 14, needed: 30, recent_weekly: 11 });
    expect(await pace("2026-01-23")).toMatchObject({ days: 1, needed: 60 });
    expect(await pace("2026-01-24")).toMatchObject({ days: 0, needed: null });
    db.raw.prepare("UPDATE chapters SET word_count = 100 WHERE id = 'c'").run();
    expect(await pace("2026-01-24")).toBeNull();
  });

  it("counts only unresolved margin notes on live chapters in reading order", async () => {
    db.raw.exec(`UPDATE chapters SET position = 2 WHERE id = 'c';
      INSERT INTO chapters (id, project_id, title, position, revision_status, created_at, updated_at, deleted_at) VALUES
      ('done', 'p', 'Done', 0, 'done', '${ts}', '${ts}', NULL),
      ('gone', 'p', 'Gone', 1, 'drafting', '${ts}', '${ts}', '${ts}');
      INSERT INTO margin_notes (id, project_id, chapter_id, quote, prefix, suffix, body, resolved_at, created_at, updated_at) VALUES
      ('open', 'p', 'done', 'text', '', '', 'Check this', NULL, '${ts}', '${ts}'),
      ('closed', 'p', 'c', 'text', '', '', 'Fixed', '${ts}', '${ts}', '${ts}'),
      ('trashed', 'p', 'gone', 'text', '', '', 'Check this', NULL, '${ts}', '${ts}');`);
    const data = await (await request("/api/projects/p/analytics?today=2026-01-10")).json() as ProjectAnalytics;
    expect(data.chapters).toMatchObject([{ id: "done", open_notes: 1 }, { id: "c", open_notes: 0 }]);
  });
});

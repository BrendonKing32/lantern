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

  describe("range", () => {
    const analytics = async (query = "") =>
      await (await request(`/api/projects/p/analytics?today=2026-01-10${query}`)).json() as ProjectAnalytics;
    const day = (date: string, words: number, revised = 0) =>
      db.raw.prepare("INSERT INTO daily_words (project_id, day, words, revised) VALUES ('p', ?, ?, ?)").run(date, words, revised);

    it("looks back 30 days by default, one bar per day with empty days filled in", async () => {
      day("2026-01-09", 20);
      db.raw.prepare("INSERT INTO writing_activity (id, project_id, chapter_id, occurred_at, day, local_weekday, local_hour, words, revised) VALUES ('w', 'p', 'c', ?, '2026-01-09', 5, 9, 20, 0)").run(ts);
      const data = await analytics();
      expect(data).toMatchObject({
        range: 30,
        since: "2025-12-12",
        bucket: "day",
        patterns_since: "2026-01-09",
        period_words: 20,
        active_days: 1,
        average_per_active_day: 20,
        projected_date: "2026-01-13",
      });
      expect(data.days).toHaveLength(30);
      expect(data.days[0]).toEqual({ day: "2025-12-12", words: 0, revised: 0 });
      expect(data.days.at(-2)).toEqual({ day: "2026-01-09", words: 20, revised: 0 });
      expect(data.days.at(-1)).toEqual({ day: "2026-01-10", words: 0, revised: 0 });
    });

    it("counts a day 60 days old in 90 days but not in 30", async () => {
      day("2025-11-11", 300, 40);
      expect(await analytics("&range=30")).toMatchObject({ range: 30, period_words: 0, period_revised: 0, active_days: 0 });
      const data = await analytics("&range=90");
      expect(data).toMatchObject({ range: 90, since: "2025-10-13", bucket: "day", period_words: 300, period_revised: 40, active_days: 1 });
      expect(data.days).toHaveLength(90);
      expect(data.days.find((d) => d.day === "2025-11-11")).toEqual({ day: "2025-11-11", words: 300, revised: 40 });
    });

    it("starts All time at the novel's first day, or today when there is none", async () => {
      expect(await analytics("&range=all")).toMatchObject({ range: "all", since: "2026-01-10", bucket: "week", period_words: 0 });
      db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES ('other', 'Other', ?, ?)").run(ts, ts);
      db.raw.prepare("INSERT INTO daily_words (project_id, day, words, revised) VALUES ('other', '2020-01-01', 5, 0)").run();
      day("2025-12-01", 50);
      day("2026-01-02", 25);
      const data = await analytics("&range=all");
      expect(data).toMatchObject({ range: "all", since: "2025-12-01", bucket: "week", period_words: 75, active_days: 2 });
      expect(data.days[0]).toEqual({ day: "2025-12-01", words: 50, revised: 0 });
    });

    it("groups a year into Monday-start weeks with empty weeks filled in", async () => {
      day("2025-06-04", 100);
      day("2025-06-08", 30);
      day("2026-01-05", 7);
      const data = await analytics("&range=365");
      expect(data).toMatchObject({ range: 365, since: "2025-01-11", bucket: "week", period_words: 137 });
      expect(data.days[0].day).toBe("2025-01-06");
      expect(data.days.at(-1)).toEqual({ day: "2026-01-05", words: 7, revised: 0 });
      expect(data.days).toHaveLength(53);
      for (const [i, bar] of data.days.entries()) {
        expect(new Date(`${bar.day}T00:00:00Z`).getUTCDay()).toBe(1);
        if (i > 0) expect(Date.parse(bar.day) - Date.parse(data.days[i - 1].day)).toBe(7 * 86_400_000);
      }
      expect(data.days.find((d) => d.day === "2025-06-02")).toEqual({ day: "2025-06-02", words: 130, revised: 0 });
      expect(data.days.filter((d) => d.words === 0)).toHaveLength(51);
    });

    it("groups All time over three years into months", async () => {
      day("2023-01-15", 10);
      day("2023-01-31", 5);
      day("2024-02-29", 8);
      const data = await analytics("&range=all");
      expect(data).toMatchObject({ since: "2023-01-15", bucket: "month", period_words: 23 });
      expect(data.days).toHaveLength(37);
      expect(data.days[0]).toEqual({ day: "2023-01-01", words: 15, revised: 0 });
      expect(data.days.find((d) => d.day === "2024-02-01")).toEqual({ day: "2024-02-01", words: 8, revised: 0 });
      expect(data.days.at(-1)?.day).toBe("2026-01-01");
    });

    it("keeps target pace on the last 30 days for every range", async () => {
      db.raw.prepare("UPDATE projects SET target_words = 10000, target_date = '2026-03-01' WHERE id = 'p'").run();
      day("2025-03-01", 5000);
      day("2025-11-20", 900);
      day("2026-01-03", 60);
      day("2026-01-09", 20);
      const results = await Promise.all(["", "&range=30", "&range=90", "&range=365", "&range=all"].map(analytics));
      for (const data of results) {
        expect(data.projected_date).toBe(results[0].projected_date);
        expect(data.deadline_pace).toEqual(results[0].deadline_pace);
      }
      expect(results[0].deadline_pace?.recent_weekly).toBe(19);
      expect(results[4].average_per_active_day).toBe(1495);
      expect(results[0].average_per_active_day).toBe(40);
    });

    it("treats an invalid range as 30 days", async () => {
      day("2025-11-11", 300);
      day("2026-01-09", 20);
      expect(await analytics("&range=7")).toEqual(await analytics("&range=30"));
      expect(await analytics("&range=nonsense")).toMatchObject({ range: 30, period_words: 20 });
    });

    it("counts writing patterns from the range only", async () => {
      db.raw.exec(`INSERT INTO writing_activity (id, project_id, chapter_id, occurred_at, day, local_weekday, local_hour, words, revised) VALUES
        ('old', 'p', 'c', '2025-11-11T09:00:00.000Z', '2025-11-11', 2, 9, 300, 0),
        ('new', 'p', 'c', '2026-01-09T09:00:00.000Z', '2026-01-09', 5, 9, 20, 0);`);
      expect((await analytics()).hours[9]).toMatchObject({ words: 20, saves: 1 });
      expect((await analytics("&range=90")).hours[9]).toMatchObject({ words: 320, saves: 2 });
      expect((await analytics("&range=365")).patterns_since).toBe("2025-11-11");
    });
  });
});

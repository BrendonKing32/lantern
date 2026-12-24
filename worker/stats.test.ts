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

  it("counts zero, one and several open notes per chapter, leaving out resolved ones", async () => {
    db.raw.exec(`INSERT INTO chapters (id, project_id, title, position, revision_status, created_at, updated_at) VALUES
      ('one', 'p', 'One', 1, 'drafting', '${ts}', '${ts}'),
      ('many', 'p', 'Many', 2, 'drafting', '${ts}', '${ts}'),
      ('resolved', 'p', 'Resolved', 3, 'drafting', '${ts}', '${ts}');
      INSERT INTO projects (id, title, created_at, updated_at) VALUES ('other', 'Other', '${ts}', '${ts}');
      INSERT INTO chapters (id, project_id, title, position, revision_status, created_at, updated_at) VALUES
      ('elsewhere', 'other', 'Elsewhere', 0, 'drafting', '${ts}', '${ts}');
      INSERT INTO margin_notes (id, project_id, chapter_id, quote, prefix, suffix, body, resolved_at, created_at, updated_at) VALUES
      ('o1', 'p', 'one', 'text', '', '', 'Open', NULL, '${ts}', '${ts}'),
      ('o1r', 'p', 'one', 'text', '', '', 'Done', '${ts}', '${ts}', '${ts}'),
      ('m1', 'p', 'many', 'text', '', '', 'Open', NULL, '${ts}', '${ts}'),
      ('m2', 'p', 'many', 'text', '', '', 'Open', NULL, '${ts}', '${ts}'),
      ('m3', 'p', 'many', 'text', '', '', 'Open', NULL, '${ts}', '${ts}'),
      ('mr', 'p', 'many', 'text', '', '', 'Done', '${ts}', '${ts}', '${ts}'),
      ('r1', 'p', 'resolved', 'text', '', '', 'Done', '${ts}', '${ts}', '${ts}'),
      ('r2', 'p', 'resolved', 'text', '', '', 'Done', '${ts}', '${ts}', '${ts}'),
      ('x1', 'other', 'elsewhere', 'text', '', '', 'Open', NULL, '${ts}', '${ts}');`);
    const data = await (await request("/api/projects/p/analytics?today=2026-01-10")).json() as ProjectAnalytics;
    expect(data.chapters.map((c) => [c.id, c.open_notes])).toEqual([
      ["c", 0], ["one", 1], ["many", 3], ["resolved", 0],
    ]);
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

  describe("where your words went", () => {
    const activity = async (query = "") =>
      (await (await request(`/api/projects/p/analytics?today=2026-01-10${query}`)).json() as ProjectAnalytics).chapter_activity;
    let n = 0;
    const save = (chapter: string, day: string, words: number, revised = 0, at = `${day}T09:00:00.000Z`) =>
      db.raw.prepare(`INSERT INTO writing_activity (id, project_id, chapter_id, occurred_at, day, local_weekday, local_hour, words, revised)
        VALUES (?, 'p', ?, ?, ?, 1, 9, ?, ?)`).run(`w${n++}`, chapter, at, day, words, revised);
    const chapter = (id: string, title: string, position: number, deleted = false) =>
      db.raw.prepare("INSERT INTO chapters (id, project_id, title, position, created_at, updated_at, deleted_at) VALUES (?, 'p', ?, ?, ?, ?, ?)")
        .run(id, title, position, ts, ts, deleted ? ts : null);

    it("sorts chapters by net and revised words, then by book position", async () => {
      chapter("a", "Alpha", 1);
      chapter("b", "Beta", 2);
      chapter("tie", "Tie", 3);
      save("a", "2026-01-08", 100, 50);
      save("a", "2026-01-09", 20, 0, "2026-01-09T10:30:00.000Z");
      save("b", "2026-01-09", 300, 10);
      save("tie", "2026-01-09", 0, 170);
      save("c", "2026-01-09", 70, 100);
      expect(await activity()).toEqual([
        { chapter_id: "b", title: "Beta", words: 300, revised: 10, saves: 1, last_at: "2026-01-09T09:00:00.000Z" },
        { chapter_id: "c", title: "Chapter", words: 70, revised: 100, saves: 1, last_at: "2026-01-09T09:00:00.000Z" },
        { chapter_id: "a", title: "Alpha", words: 120, revised: 50, saves: 2, last_at: "2026-01-09T10:30:00.000Z" },
        { chapter_id: "tie", title: "Tie", words: 0, revised: 170, saves: 1, last_at: "2026-01-09T09:00:00.000Z" },
      ]);
    });

    it("ranks a chapter that was mostly cut above a smaller addition", async () => {
      chapter("cut", "Cut", 1);
      save("c", "2026-01-09", 100);
      save("cut", "2026-01-09", -600);
      expect((await activity()).map((row) => [row.chapter_id, row.words])).toEqual([["cut", -600], ["c", 100]]);
    });

    it("groups deleted chapters into one last row without titles", async () => {
      chapter("gone", "Secret title", 1, true);
      chapter("also", "Another", 2, true);
      save("gone", "2026-01-08", 900, 5);
      save("also", "2026-01-09", -40, 20, "2026-01-09T11:00:00.000Z");
      save("c", "2026-01-09", 10);
      const rows = await activity();
      expect(rows).toEqual([
        { chapter_id: "c", title: "Chapter", words: 10, revised: 0, saves: 1, last_at: "2026-01-09T09:00:00.000Z" },
        { chapter_id: null, title: "", words: 860, revised: 25, saves: 2, last_at: "2026-01-09T11:00:00.000Z" },
      ]);
      expect(JSON.stringify(rows)).not.toContain("Secret title");
    });

    it("counts only the range and leaves out chapters with no activity", async () => {
      chapter("quiet", "Quiet", 1);
      chapter("old", "Old", 2);
      save("old", "2025-11-11", 500);
      save("c", "2025-11-11", 40);
      save("c", "2026-01-09", 20);
      expect(await activity()).toEqual([
        { chapter_id: "c", title: "Chapter", words: 20, revised: 0, saves: 1, last_at: "2026-01-09T09:00:00.000Z" },
      ]);
      expect((await activity("&range=90")).map((row) => [row.chapter_id, row.words])).toEqual([["old", 500], ["c", 60]]);
      db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES ('other', 'Other', ?, ?)").run(ts, ts);
      db.raw.prepare("INSERT INTO chapters (id, project_id, title, position, created_at, updated_at) VALUES ('x', 'other', 'Elsewhere', 0, ?, ?)").run(ts, ts);
      db.raw.prepare(`INSERT INTO writing_activity (id, project_id, chapter_id, occurred_at, day, local_weekday, local_hour, words, revised)
        VALUES ('elsewhere', 'other', 'x', ?, '2026-01-09', 1, 9, 999, 0)`).run(ts);
      expect(await activity()).toHaveLength(1);
    });

    it("doesn't count restores or replacements", async () => {
      db.raw.prepare("UPDATE chapters SET word_count = 3 WHERE id = 'c'").run();
      await env.BUCKET.put("projects/p/chapters/c.md", "One two three.", { customMetadata: { version: "0" } });
      const put = (content: string, baseVersion: number, extra: Record<string, unknown> = {}) =>
        request("/api/chapters/c", "PUT", { content, baseVersion, day: "2026-01-10", ...extra });
      expect((await put("One two three four.", 0)).status).toBe(200);
      expect((await put("Back to an old version.", 1, { snapshot: "restore" })).status).toBe(200);
      expect((await put("Replaced across the book.", 2, { snapshot: "replace" })).status).toBe(200);
      expect(await activity()).toMatchObject([{ chapter_id: "c", words: 1, saves: 1 }]);
    });
  });

  describe("sessions", () => {
    const sessions = async (query = "") =>
      (await (await request(`/api/projects/p/analytics?today=2026-01-10${query}`)).json() as ProjectAnalytics).sessions;
    let n = 0;
    /** A save at `at` (UTC), counted on its UTC day unless a local day is given. */
    const save = (at: string, words = 10, revised = 0, day = at.slice(0, 10)) =>
      db.raw.prepare(`INSERT INTO writing_activity (id, project_id, chapter_id, occurred_at, day, local_weekday, local_hour, words, revised)
        VALUES (?, 'p', 'c', ?, ?, 1, 9, ?, ?)`).run(`s${String(n++).padStart(6, "0")}`, at, day, words, revised);
    /** Saves every `step` minutes from `start` for `minutes`, sharing the words between them. */
    const session = (start: string, minutes: number, words: number, revised = 0, step = 10) => {
      const saves = Math.floor(minutes / step) + 1;
      for (let i = 0; i < saves; i++) {
        const at = new Date(Date.parse(start) + Math.min(minutes, i * step) * 60_000).toISOString();
        save(at, i === 0 ? words - Math.trunc(words / saves) * (saves - 1) : Math.trunc(words / saves), i === 0 ? revised : 0);
      }
    };

    it("starts a new session after a pause of more than 30 minutes", async () => {
      save("2026-01-09T09:00:00.000Z");
      save("2026-01-09T09:10:00.000Z");
      save("2026-01-09T09:20:00.000Z");
      save("2026-01-09T09:51:00.000Z", 40);
      expect(await sessions()).toEqual({
        count: 2,
        median_minutes: 13,
        words_per_hour: null,
        mostly_revision: false,
        lengths: { under_15: 1, to_45: 1, to_90: 0, over_90: 0 },
        longest: { started_at: "2026-01-09T09:00:00.000Z", minutes: 20, words: 30 },
      });
    });

    it("counts a single save as a 5-minute session", async () => {
      save("2026-01-09T09:00:00.000Z", 120);
      expect(await sessions()).toMatchObject({ count: 1, median_minutes: 5, longest: { minutes: 5, words: 120 } });
    });

    it("puts a session crossing local midnight on its first day", async () => {
      save("2026-01-09T23:50:00.000Z", 10, 0, "2026-01-09");
      save("2026-01-10T00:10:00.000Z", 10, 0, "2026-01-10");
      expect(await sessions()).toMatchObject({ count: 1, longest: { started_at: "2026-01-09T23:50:00.000Z", minutes: 20, words: 20 } });
    });

    it("leaves out a session whose first save is before the range", async () => {
      save("2025-12-11T23:50:00.000Z", 10, 0, "2025-12-11");
      save("2025-12-12T00:10:00.000Z", 10, 0, "2025-12-12");
      save("2025-12-12T09:00:00.000Z", 30, 0, "2025-12-12");
      expect(await sessions()).toMatchObject({ count: 1, longest: { started_at: "2025-12-12T09:00:00.000Z", words: 30 } });
      expect(await sessions("&range=90")).toMatchObject({ count: 2 });
    });

    it("sorts sessions into length buckets", async () => {
      session("2026-01-02T09:00:00.000Z", 0, 10);
      session("2026-01-03T09:00:00.000Z", 14, 10, 0, 7);
      session("2026-01-04T09:00:00.000Z", 15, 10, 0, 5);
      session("2026-01-05T09:00:00.000Z", 60, 10);
      session("2026-01-06T09:00:00.000Z", 90, 10);
      session("2026-01-07T09:00:00.000Z", 130, 10);
      expect(await sessions()).toMatchObject({
        count: 6,
        median_minutes: 38,
        lengths: { under_15: 2, to_45: 1, to_90: 1, over_90: 2 },
        longest: { started_at: "2026-01-07T09:00:00.000Z", minutes: 130 },
      });
    });

    it("works out words per hour from longer sessions with net words only", async () => {
      session("2026-01-02T09:00:00.000Z", 60, 1000);
      session("2026-01-03T09:00:00.000Z", 60, 1400);
      session("2026-01-04T09:00:00.000Z", 10, 300);
      save("2026-01-05T09:00:00.000Z", 900);
      session("2026-01-06T09:00:00.000Z", 60, -200);
      expect(await sessions()).toMatchObject({ count: 5, words_per_hour: 1200, mostly_revision: false });
    });

    it("hides words per hour under 2 hours of longer sessions", async () => {
      session("2026-01-02T09:00:00.000Z", 60, 1000);
      session("2026-01-03T09:00:00.000Z", 50, 1000);
      expect(await sessions()).toMatchObject({ count: 2, words_per_hour: null, mostly_revision: false });
    });

    it("says when the range is mostly revision", async () => {
      session("2026-01-02T09:00:00.000Z", 90, 100, 500);
      session("2026-01-03T09:00:00.000Z", 90, 100, 500);
      expect(await sessions()).toMatchObject({ count: 2, words_per_hour: null, mostly_revision: true });
    });

    it("has no sessions in an empty range", async () => {
      expect(await sessions()).toEqual({
        count: 0, median_minutes: null, words_per_hour: null, mostly_revision: false,
        lengths: { under_15: 0, to_45: 0, to_90: 0, over_90: 0 }, longest: null,
      });
    });

    it("matches a straightforward count over 10,000 saves", async () => {
      db.raw.prepare("INSERT INTO daily_words (project_id, day, words, revised) VALUES ('p', '2025-01-01', 1, 0)").run();
      const gaps = [1, 4, 12, 29, 30, 31, 3, 45, 7, 240, 2, 18, 9];
      const saves: { at: number; words: number; revised: number }[] = [];
      let at = Date.parse("2025-01-01T06:00:00.000Z");
      for (let i = 0; i < 10_000; i++) {
        saves.push({ at, words: (i * 37) % 251 - 60, revised: (i * 13) % 97 });
        at += gaps[(i * 7) % gaps.length] * 60_000;
      }
      expect(saves.at(-1)!.at).toBeLessThan(Date.parse("2026-01-10T00:00:00.000Z"));
      db.raw.exec("BEGIN");
      for (const row of saves) save(new Date(row.at).toISOString(), row.words, row.revised);
      db.raw.exec("COMMIT");

      const expected: { start: number; end: number; words: number; revised: number; saves: number }[] = [];
      for (const row of saves) {
        const last = expected.at(-1);
        if (last && row.at - last.end <= 30 * 60_000) {
          Object.assign(last, { end: row.at, words: last.words + row.words, revised: last.revised + row.revised, saves: last.saves + 1 });
        } else {
          expected.push({ start: row.at, end: row.at, words: row.words, revised: row.revised, saves: 1 });
        }
      }
      const minutes = (s: (typeof expected)[number]) => Math.max(5, (s.end - s.start) / 60_000);
      const rated = expected.filter((s) => minutes(s) >= 15 && s.words > 0 && !(s.saves === 1 && s.words > 500));
      const hours = rated.reduce((sum, s) => sum + minutes(s), 0) / 60;
      const longest = expected.reduce((best, s) => (minutes(s) > minutes(best) ? s : best));
      const sorted = expected.map(minutes).sort((a, b) => a - b);
      const mid = sorted.length >> 1;

      const started = performance.now();
      const data = await sessions("&range=all");
      expect(performance.now() - started).toBeLessThan(5_000);
      expect(data).toEqual({
        count: expected.length,
        median_minutes: Math.round(sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2),
        words_per_hour: Math.round(rated.reduce((sum, s) => sum + s.words, 0) / hours),
        mostly_revision: false,
        lengths: {
          under_15: expected.filter((s) => minutes(s) < 15).length,
          to_45: expected.filter((s) => minutes(s) >= 15 && minutes(s) < 45).length,
          to_90: expected.filter((s) => minutes(s) >= 45 && minutes(s) < 90).length,
          over_90: expected.filter((s) => minutes(s) >= 90).length,
        },
        longest: { started_at: new Date(longest.start).toISOString(), minutes: Math.round(minutes(longest)), words: longest.words },
      });
      expect(data.count).toBeGreaterThan(500);
    });
  });

  describe("records", () => {
    const records = async (query = "") =>
      (await (await request(`/api/projects/p/analytics?today=2026-01-10${query}`)).json() as ProjectAnalytics).records;
    const day = (date: string, words: number, project = "p") =>
      db.raw.prepare("INSERT INTO daily_words (project_id, day, words, revised) VALUES (?, ?, ?, 0)").run(project, date, words);

    it("finds the best day and the best Monday-start week, across a month boundary", async () => {
      // Mon Dec 29 – Sun Jan 4 spans two months: 200 + 150 + 100 = 450.
      day("2025-12-29", 200);
      day("2025-12-31", 150);
      day("2026-01-04", 100);
      // Mon Jan 5: the single best day, but its week totals only 400 − 20.
      day("2026-01-05", 400);
      day("2026-01-06", -20);
      // Sun Dec 28 belongs to the week before.
      day("2025-12-28", 300);
      expect(await records()).toMatchObject({
        best_day: { day: "2026-01-05", words: 400 },
        best_week: { start: "2025-12-29", words: 450 },
      });
    });

    it("breaks a run on a day with net words of 0 or less, and ignores the daily goal", async () => {
      await request("/api/goal", "PUT", { daily_goal: 1000 });
      day("2025-12-20", 5);
      day("2025-12-21", 5);
      day("2025-12-22", 0);
      day("2025-12-23", 5);
      day("2025-12-24", 5);
      day("2025-12-25", 5);
      day("2025-12-26", -3);
      day("2025-12-27", 5);
      // A missing day breaks a run too.
      day("2025-12-29", 5);
      expect((await records()).longest_run).toEqual({ start: "2025-12-23", end: "2025-12-25", days: 3 });
    });

    it("gives null everywhere for a range with only negative days", async () => {
      day("2026-01-08", -50);
      day("2026-01-09", -10);
      expect(await records()).toEqual({ best_day: null, best_week: null, longest_run: null });
    });

    it("counts only the selected range", async () => {
      day("2025-11-01", 900);
      day("2026-01-09", 10);
      expect((await records()).best_day).toEqual({ day: "2026-01-09", words: 10 });
      expect((await records("&range=90")).best_day).toEqual({ day: "2025-11-01", words: 900 });
    });

    it("never counts another novel's days", async () => {
      db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES ('other', 'Other', ?, ?)").run(ts, ts);
      day("2026-01-07", 5000, "other");
      day("2026-01-08", 5000, "other");
      day("2026-01-09", 30);
      expect(await records()).toEqual({
        best_day: { day: "2026-01-09", words: 30 },
        best_week: { start: "2026-01-05", words: 30 },
        longest_run: { start: "2026-01-09", end: "2026-01-09", days: 1 },
      });
    });
  });
});

describe("daily_words query plans", () => {
  const plan = (sql: string, ...args: string[]) =>
    (db.raw.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args) as { detail: string }[])
      .map((row) => row.detail).join("\n");

  it("finds a novel's first writing day by seeking the project index", () => {
    expect(plan("SELECT MIN(day) AS day FROM daily_words WHERE project_id = ?", "p"))
      .toContain("USING COVERING INDEX idx_daily_words_project (project_id=?)");
  });

  it("reads a novel's day range by seeking the project index", () => {
    expect(plan(`SELECT day, SUM(words) AS words, SUM(revised) AS revised FROM daily_words
      WHERE project_id = ? AND day >= ? AND day <= ? GROUP BY day ORDER BY day`, "p", "2026-01-01", "2026-01-10"))
      .toContain("USING INDEX idx_daily_words_project (project_id=? AND day>? AND day<?)");
  });
});

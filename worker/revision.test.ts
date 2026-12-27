import { beforeEach, describe, expect, it } from "vitest";
import worker, { type Env } from "./index";
import { memoryR2, sqliteD1 } from "./testing/d1";

let db: ReturnType<typeof sqliteD1>;
let env: Env;
beforeEach(() => {
  db = sqliteD1();
  const bucket = memoryR2();
  env = { DB: db, BUCKET: bucket, ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
  db.raw.exec("INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p', 'Book', '2026-01-01', '2026-01-01')");
  db.raw.exec("INSERT INTO chapters (id, project_id, title, position, created_at, updated_at) VALUES ('c', 'p', 'Chapter', 0, '2026-01-01', '2026-01-01')");
});
const request = (method: string, path: string, payload?: unknown) => worker.fetch(new Request(`https://test.local${path}`, {
  method, headers: payload === undefined ? {} : { "content-type": "application/json" },
  body: payload === undefined ? undefined : JSON.stringify(payload),
}), env);

describe("revision status and statistics", () => {
  it("records author save activity and returns project analytics", async () => {
    db.raw.exec("UPDATE projects SET target_words = 100, target_date = '2026-12-31' WHERE id = 'p'");
    db.raw.exec("UPDATE chapters SET word_count = 20, revision_status = 'revising' WHERE id = 'c'");
    db.raw.exec("INSERT INTO daily_words (day, project_id, words, revised) VALUES ('2026-11-24','p',20,7)");

    const save = await request("PUT", "/api/chapters/c", {
      content: "one two three",
      baseVersion: 0,
      day: "2026-11-24",
      writtenAt: Date.parse("2026-11-24T15:30:00Z"),
      localHour: 10,
      localWeekday: 2,
      revised: 7,
    });
    expect(save.status).toBe(200);

    const analytics = await (await request("GET", "/api/projects/p/analytics?today=2026-11-24")).json() as Record<string, unknown>;
    expect(analytics).toMatchObject({
      project_words: 3,
      target_words: 100,
      period_words: 3,
      period_revised: 14,
      active_days: 1,
      average_per_active_day: 3,
    });
    expect(db.raw.prepare("SELECT project_id, local_hour, local_weekday, words, revised FROM writing_activity").get())
      .toEqual({ project_id: "p", local_hour: 10, local_weekday: 2, words: -17, revised: 7 });
  });

  it("counts capped author revisions, not restore, replacement, conflict or rejected saves", async () => {
    for (const [version, snapshot, revised] of [[0, undefined, 60_000], [1, "restore", 20], [2, "replace", 20], [3, "conflict", 20]] as const) {
      expect((await request("PUT", "/api/chapters/c", { content: `Text ${version}`, baseVersion: version, day: "2026-11-24", snapshot, revised })).status).toBe(200);
    }
    expect((await request("PUT", "/api/chapters/c", { content: "conflict", baseVersion: 0, revised: 99 })).status).toBe(409);
    expect(db.raw.prepare("SELECT revised FROM daily_words WHERE day = '2026-11-24'").get()).toEqual({ revised: 50_000 });
    expect((await request("PUT", "/api/chapters/c", { content: "bad", baseVersion: 4, revised: -1 })).status).toBe(400);
  });

  describe("moved words", () => {
    const save = (content: string, baseVersion: number, extra: Record<string, unknown>) =>
      request("PUT", "/api/chapters/c", { content, baseVersion, day: "2026-11-24", ...extra });
    const daily = () => db.raw.prepare("SELECT words, revised FROM daily_words WHERE day = '2026-11-24'").get();
    const activity = () => db.raw.prepare("SELECT words, revised FROM writing_activity ORDER BY rowid").all();

    it("leaves words moved out and back in out of the day and the activity, and counts what was typed with them", async () => {
      await save("one two three four five", 0, {});
      const out = await save("four five six", 1, { moved: -3, revised: 1 });
      expect(await out.json()).toMatchObject({ version: 2, word_count: 3, today_words: 6 });
      expect((await save("one two three four five six seven", 2, { moved: 3, revised: 1 })).status).toBe(200);
      expect((await save("four five six seven", 3, { moved: -3 })).status).toBe(200);
      expect(activity()).toEqual([
        { words: 5, revised: 0 }, { words: 1, revised: 1 }, { words: 1, revised: 1 }, { words: 0, revised: 0 },
      ]);
      expect(daily()).toEqual({ words: 7, revised: 2 });
    });

    it("ignores moved words on a restore, a replacement and a version choice", async () => {
      await save("one two three", 0, {});
      const words = (snapshot: string, version: number, content: string, moved?: number) =>
        save(content, version, { snapshot, moved }).then(async (res) => (await res.json() as { today_words: number }).today_words);
      expect(await words("restore", 1, "one", -2)).toBe(3);
      expect(await words("replace", 2, "one two", 1)).toBe(3);
      expect(await words("conflict", 3, "one two three four", 2)).toBe(5);
      expect(activity()).toHaveLength(1);
    });

    it("refuses moved words that aren't a whole number within 50,000 either way, saving nothing", async () => {
      await save("one", 0, {});
      const before = [daily(), activity()];
      for (const moved of [50_001, -50_001, 1.5, "3", null]) expect((await save("changed", 1, { moved })).status).toBe(400);
      expect([daily(), activity()]).toEqual(before);
      expect(await (await request("GET", "/api/chapters/c")).json()).toMatchObject({ content: "one", version: 1 });
      expect((await save("two", 1, { moved: -50_000 })).status).toBe(200);
      expect((await save("three", 2, { moved: 50_000 })).status).toBe(200);
      expect(daily()).toEqual({ words: 1, revised: 0 });
    });
  });

  it("calculates current and best streaks with revision off and on", async () => {
    db.raw.exec("INSERT INTO settings (key, value) VALUES ('daily_goal', '10')");
    db.raw.exec("INSERT INTO daily_words (day, project_id, words, revised) VALUES ('2026-11-20','p',12,0), ('2026-11-21','p',0,11), ('2026-11-22','p',10,0), ('2026-11-23','p',0,15), ('2026-11-24','p',0,12)");
    const stats = async () => (await (await request("GET", "/api/stats?today=2026-11-24")).json()) as Record<string, unknown>;
    expect(await stats()).toMatchObject({ streak: 0, best_streak: 1, revised_today: 12, streak_counts_revision: false });
    await request("PUT", "/api/streak-revision", { streak_counts_revision: true });
    expect(await stats()).toMatchObject({ streak: 5, best_streak: 5, revised_today: 12, streak_counts_revision: true });
    await request("PUT", "/api/streak-revision", { streak_counts_revision: false });
    expect(await stats()).toMatchObject({ streak: 0, best_streak: 1 });
  });

  it("validates chapter and scene statuses", async () => {
    for (const status of ["drafting", "revising", "done"]) {
      expect((await request("PATCH", "/api/chapters/c", { revision_status: status })).status).toBe(200);
    }
    expect((await request("PATCH", "/api/chapters/c", { revision_status: "planned" })).status).toBe(400);
    const scene = await (await request("POST", "/api/chapters/c/scenes")).json() as { id: string };
    for (const status of ["planned", "drafted", "revising", "done"]) {
      expect((await request("PATCH", `/api/scenes/${scene.id}`, { status })).status).toBe(200);
    }
    expect((await request("PATCH", `/api/scenes/${scene.id}`, { status: "unknown" })).status).toBe(400);
  });

  it("does not overwrite omitted details in concurrent patches", async () => {
    const responses = await Promise.all([
      request("PATCH", "/api/chapters/c", { title: "New title" }),
      request("PATCH", "/api/chapters/c", { synopsis: "New synopsis" }),
      request("PATCH", "/api/chapters/c", { revision_status: "done" }),
    ]);
    expect(responses.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(db.raw.prepare("SELECT title, synopsis, revision_status FROM chapters WHERE id = 'c'").get())
      .toEqual({ title: "New title", synopsis: "New synopsis", revision_status: "done" });
  });

  it("counts revision-only days without a goal and keeps yesterday's streak until today qualifies", async () => {
    db.raw.exec("INSERT INTO settings (key, value) VALUES ('streak_counts_revision', '1')");
    db.raw.exec("INSERT INTO daily_words (day, project_id, words, revised) VALUES ('2026-11-22','p',0,1), ('2026-11-23','p',-2,2)");
    const stats = await (await request("GET", "/api/stats?today=2026-11-24")).json();
    expect(stats).toMatchObject({ streak: 2, best_streak: 2, revised_today: 0 });
  });
});

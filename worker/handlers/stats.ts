import type { ProjectAnalytics, Stats } from "../../shared/types";
import type { Env } from "../env";
import { body, HttpError, isDay, json, now, type Handler } from "../http";
import { requireProject } from "../db";

const DAY_MS = 86_400_000;
const shiftDay = (day: string, by: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + by * DAY_MS).toISOString().slice(0, 10);

async function dailyGoal(env: Env): Promise<number | null> {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'daily_goal'").first<{ value: string }>();
  const n = row ? Number(row.value) : NaN;
  return Number.isInteger(n) && n > 0 ? n : null;
}

export const getStats: Handler = async (req, env) => {
  const q = new URL(req.url).searchParams.get("today");
  const today = isDay(q) ? q : now().slice(0, 10);
  const [goal, setting, { results }] = await Promise.all([
    dailyGoal(env),
    env.DB.prepare("SELECT value FROM settings WHERE key = 'streak_counts_revision'").first<{ value: string }>(),
    env.DB.prepare(
      `SELECT day, SUM(words) AS words, SUM(revised) AS revised FROM daily_words
        WHERE day >= ? AND day <= ? GROUP BY day ORDER BY day`,
    )
      .bind(shiftDay(today, -400), today)
      .all<{ day: string; words: number; revised: number }>(),
  ]);
  const countsRevision = setting?.value === "1";
  // A year back is plenty for the streak; the calendar shows the last 12 weeks.
  const byDay = new Map(results.map((r) => [r.day, r.words]));
  const revisedByDay = new Map(results.map((r) => [r.day, r.revised]));
  const met = (d: string) => (byDay.get(d) ?? 0) >= (goal ?? 1) ||
    (countsRevision && (revisedByDay.get(d) ?? 0) >= (goal ?? 1));

  // Today only adds to the streak once it's met; until then it can't break it.
  let streak = 0;
  for (let d = met(today) ? today : shiftDay(today, -1); met(d); d = shiftDay(d, -1)) streak++;

  let best = 0;
  let run = 0;
  let prev: string | null = null;
  for (const r of results) {
    if (!met(r.day)) {
      run = 0;
    } else {
      run = prev !== null && shiftDay(prev, 1) === r.day && run > 0 ? run + 1 : 1;
      best = Math.max(best, run);
    }
    prev = r.day;
  }

  const since = shiftDay(today, -83);
  const stats: Stats = {
    daily_goal: goal,
    today: byDay.get(today) ?? 0,
    revised_today: revisedByDay.get(today) ?? 0,
    streak_counts_revision: countsRevision,
    streak,
    best_streak: Math.max(best, streak),
    days: results.filter((r) => r.day >= since && (r.words !== 0 || r.revised !== 0)).map(({ day, words }) => ({ day, words })),
  };

  return json(stats);
};

export const getProjectAnalytics: Handler = async (req, env, p) => {
  await requireProject(env, p.id);
  const q = new URL(req.url).searchParams.get("today");
  const today = isDay(q) ? q : now().slice(0, 10);
  const since = shiftDay(today, -29);

  const [project, projectWords, { results: daily }, { results: chapterRows }, { results: weekdayRows }, { results: hourRows }] =
    await Promise.all([
      env.DB.prepare(
        "SELECT target_words, target_date FROM projects WHERE id = ?",
      ).bind(p.id).first<{ target_words: number | null; target_date: string | null }>(),
      env.DB.prepare(
        "SELECT COALESCE(SUM(word_count), 0) AS words FROM chapters WHERE project_id = ? AND deleted_at IS NULL",
      ).bind(p.id).first<{ words: number }>(),
      env.DB.prepare(
        `SELECT day, SUM(words) AS words, SUM(revised) AS revised FROM daily_words
          WHERE project_id = ? AND day >= ? AND day <= ? GROUP BY day ORDER BY day`,
      ).bind(p.id, since, today).all<{ day: string; words: number; revised: number }>(),
      env.DB.prepare(
        `SELECT id, title, word_count, revision_status, updated_at,
          (SELECT COUNT(*) FROM margin_notes WHERE chapter_id = chapters.id AND resolved_at IS NULL) AS open_notes
          FROM chapters WHERE project_id = ? AND deleted_at IS NULL ORDER BY position`,
      ).bind(p.id).all<Omit<ProjectAnalytics["chapters"][number], "stalled">>(),
      env.DB.prepare(
        `SELECT local_weekday AS period, SUM(words) AS words, SUM(revised) AS revised, COUNT(*) AS saves
          FROM writing_activity WHERE project_id = ? AND day >= ? AND day <= ?
          GROUP BY local_weekday`,
      ).bind(p.id, since, today).all<{ period: number; words: number; revised: number; saves: number }>(),
      env.DB.prepare(
        `SELECT local_hour AS period, SUM(words) AS words, SUM(revised) AS revised, COUNT(*) AS saves
          FROM writing_activity WHERE project_id = ? AND day >= ? AND day <= ?
          GROUP BY local_hour`,
      ).bind(p.id, since, today).all<{ period: number; words: number; revised: number; saves: number }>(),
    ]);

  const periodWords = daily.reduce((sum, d) => sum + d.words, 0);
  const periodRevised = daily.reduce((sum, d) => sum + d.revised, 0);
  const positiveDays = daily.filter((d) => d.words > 0);
  const average = positiveDays.length
    ? Math.round(positiveDays.reduce((sum, d) => sum + d.words, 0) / positiveDays.length)
    : 0;

  let projectedDate: string | null = null;
  const remaining = (project?.target_words ?? 0) - (projectWords?.words ?? 0);
  if (project?.target_words && remaining > 0 && average > 0) {
    const daysNeeded = Math.ceil(remaining / average);
    projectedDate = shiftDay(today, daysNeeded);
  } else if (project?.target_words && remaining <= 0) {
    projectedDate = today;
  }

  let deadlinePace: ProjectAnalytics["deadline_pace"] = null;
  if (project?.target_date && project.target_words && remaining > 0) {
    const days = (Date.parse(project.target_date) - Date.parse(today)) / DAY_MS + 1;
    deadlinePace = {
      days: Math.max(0, days),
      needed: days <= 0 ? null : Math.ceil(remaining * Math.min(1, 7 / days)),
      recent_weekly: daily.length ? Math.round(periodWords * 7 / 30) + 0 : null,
    };
  }

  const cutoff = Date.parse(`${shiftDay(today, -14)}T00:00:00Z`);
  const chapters = chapterRows.map((chapter) => ({
    ...chapter,
    stalled: chapter.revision_status !== "done"
      && chapter.updated_at !== null
      && Date.parse(chapter.updated_at) < cutoff,
  }));

  const weekday = Array.from({ length: 7 }, (_, period) =>
    weekdayRows.find((row) => row.period === period) ?? { period, words: 0, revised: 0, saves: 0 });
  const hours = Array.from({ length: 24 }, (_, period) =>
    hourRows.find((row) => row.period === period) ?? { period, words: 0, revised: 0, saves: 0 });

  const analytics: ProjectAnalytics = {
    project_words: projectWords?.words ?? 0,
    target_words: project?.target_words ?? null,
    target_date: project?.target_date ?? null,
    period_words: periodWords,
    period_revised: periodRevised,
    active_days: positiveDays.length,
    average_per_active_day: average,
    projected_date: projectedDate,
    deadline_pace: deadlinePace,
    days: daily.map((d) => ({ day: d.day, words: d.words, revised: d.revised })),
    chapters,
    weekday,
    hours,
  };
  return json(analytics);
};

export const setStreakRevision: Handler = async (req, env) => {
  const b = await body<{ streak_counts_revision?: unknown }>(req);
  if (typeof b.streak_counts_revision !== "boolean") throw new HttpError(400, "streak_counts_revision must be true or false");
  if (b.streak_counts_revision) {
    await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('streak_counts_revision', '1') ON CONFLICT (key) DO UPDATE SET value = '1'").run();
  } else {
    await env.DB.prepare("DELETE FROM settings WHERE key = 'streak_counts_revision'").run();
  }
  return json({ streak_counts_revision: b.streak_counts_revision });
};

export const setGoal: Handler = async (req, env) => {
  const b = await body<{ daily_goal?: unknown }>(req);
  const goal = b.daily_goal ?? null;
  if (goal !== null && !(Number.isInteger(goal) && (goal as number) > 0 && (goal as number) <= 1_000_000)) {
    throw new HttpError(400, "daily_goal must be a whole number above zero");
  }
  if (goal === null) {
    await env.DB.prepare("DELETE FROM settings WHERE key = 'daily_goal'").run();
  } else {
    await env.DB.prepare(
      "INSERT INTO settings (key, value) VALUES ('daily_goal', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
    )
      .bind(String(goal))
      .run();
  }
  return json({ daily_goal: goal });
};

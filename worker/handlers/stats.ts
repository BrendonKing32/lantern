import type { AnalyticsRange, ProjectAnalytics, Stats } from "../../shared/types";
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

/** Weeks start on Monday. */
const mondayOf = (day: string) => shiftDay(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));
const monthOf = (day: string) => `${day.slice(0, 7)}-01`;
function nextMonth(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
}

/** All time shows weeks until there would be more than this many, then months. */
const MAX_WEEKS = 104;

function parseRange(value: string | null): AnalyticsRange {
  if (value === "all") return "all";
  if (value === "90") return 90;
  if (value === "365") return 365;
  return 30;
}

/** One entry per bucket from `since` to `today`, keyed by its first day, empty ones included. */
function bucketDays(
  rows: { day: string; words: number; revised: number }[],
  since: string,
  today: string,
  bucket: ProjectAnalytics["bucket"],
): ProjectAnalytics["days"] {
  const keyOf = bucket === "day" ? (d: string) => d : bucket === "week" ? mondayOf : monthOf;
  const step = bucket === "day" ? (d: string) => shiftDay(d, 1) : bucket === "week" ? (d: string) => shiftDay(d, 7) : nextMonth;
  const days: ProjectAnalytics["days"] = [];
  const byKey = new Map<string, ProjectAnalytics["days"][number]>();
  for (let key = keyOf(since); key <= today; key = step(key)) {
    const entry = { day: key, words: 0, revised: 0 };
    days.push(entry);
    byKey.set(key, entry);
  }
  for (const row of rows) {
    const entry = byKey.get(keyOf(row.day));
    if (!entry) continue;
    entry.words += row.words;
    entry.revised += row.revised;
  }
  return days;
}

/** A pause longer than this starts a new writing session. */
export const SESSION_GAP_MINUTES = 30;
/** The shortest a session can be: it covers the writing before its first save. */
const SESSION_MIN_MINUTES = 5;
/** Words per hour only counts sessions at least this long… */
const RATE_MIN_MINUTES = 15;
/** …and only once they add up to this many hours. */
const RATE_MIN_HOURS = 2;
/** A single save with more net words than this is writing done offline, synced at once. */
const OFFLINE_SAVE_WORDS = 500;

interface SessionRow {
  started_at: string;
  ended_at: string;
  day: string;
  words: number;
  revised: number;
  saves: number;
}

function writingSessions(rows: SessionRow[]): ProjectAnalytics["sessions"] {
  const sessions = rows.map((row) => ({
    ...row,
    minutes: Math.max(SESSION_MIN_MINUTES, (Date.parse(row.ended_at) - Date.parse(row.started_at)) / 60_000),
  }));
  const lengths = { under_15: 0, to_45: 0, to_90: 0, over_90: 0 };
  for (const { minutes } of sessions) {
    if (minutes < 15) lengths.under_15++;
    else if (minutes < 45) lengths.to_45++;
    else if (minutes < 90) lengths.to_90++;
    else lengths.over_90++;
  }
  const sorted = sessions.map((session) => session.minutes).sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  const median = sorted.length === 0 ? null
    : Math.round(sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2);

  const mostlyRevision = sessions.reduce((sum, session) => sum + session.revised, 0)
    > sessions.reduce((sum, session) => sum + session.words, 0);
  const rated = sessions.filter((session) => session.minutes >= RATE_MIN_MINUTES && session.words > 0
    && !(session.saves === 1 && session.words > OFFLINE_SAVE_WORDS));
  const ratedHours = rated.reduce((sum, session) => sum + session.minutes, 0) / 60;
  const wordsPerHour = mostlyRevision || ratedHours < RATE_MIN_HOURS ? null
    : Math.round(rated.reduce((sum, session) => sum + session.words, 0) / ratedHours);

  // The longest; the earliest of equals.
  const longest = sessions.reduce<(typeof sessions)[number] | null>(
    (best, session) => (!best || session.minutes > best.minutes ? session : best), null);
  return {
    count: sessions.length,
    median_minutes: median,
    words_per_hour: wordsPerHour,
    mostly_revision: mostlyRevision,
    lengths,
    longest: longest && { started_at: longest.started_at, minutes: Math.round(longest.minutes), words: longest.words },
  };
}

interface ActivityRow {
  chapter_id: string;
  title: string | null;
  position: number | null;
  words: number;
  revised: number;
  saves: number;
  last_at: string;
}

/**
 * Live chapters by `abs(words) + revised`, largest first, ties in book order, then one
 * **Deleted chapters** row for everything saved in chapters deleted since.
 */
function chapterActivity(rows: ActivityRow[]): ProjectAnalytics["chapter_activity"] {
  const live = rows
    .filter((row) => row.title !== null)
    .sort((a, b) =>
      Math.abs(b.words) + b.revised - (Math.abs(a.words) + a.revised) || (a.position ?? 0) - (b.position ?? 0))
    .map(({ chapter_id, title, words, revised, saves, last_at }) => ({ chapter_id, title: title ?? "", words, revised, saves, last_at }));
  const deleted = rows.filter((row) => row.title === null);
  if (deleted.length === 0) return live;
  return [...live, {
    chapter_id: null,
    title: "",
    words: deleted.reduce((sum, row) => sum + row.words, 0),
    revised: deleted.reduce((sum, row) => sum + row.revised, 0),
    saves: deleted.reduce((sum, row) => sum + row.saves, 0),
    last_at: deleted.reduce((latest, row) => (row.last_at > latest ? row.last_at : latest), ""),
  }];
}

/**
 * **Best day**, **Best week** (Monday-start) and **Longest run** of days with positive net words,
 * from the range's day rows (ascending, one per day). A week that began before the range counts
 * only its days in the range. Ties go to the earliest. Each is null without a positive total.
 */
function writingRecords(rows: { day: string; words: number }[]): ProjectAnalytics["records"] {
  let bestDay: ProjectAnalytics["records"]["best_day"] = null;
  const weeks = new Map<string, number>();
  let longestRun: ProjectAnalytics["records"]["longest_run"] = null;
  let runStart = "";
  let runEnd = "";
  let runDays = 0;
  for (const { day, words } of rows) {
    if (words > 0 && (!bestDay || words > bestDay.words)) bestDay = { day, words };
    const week = mondayOf(day);
    weeks.set(week, (weeks.get(week) ?? 0) + words);
    if (words <= 0) {
      runDays = 0;
      continue;
    }
    if (runDays > 0 && shiftDay(runEnd, 1) === day) {
      runDays += 1;
    } else {
      runStart = day;
      runDays = 1;
    }
    runEnd = day;
    if (!longestRun || runDays > longestRun.days) longestRun = { start: runStart, end: runEnd, days: runDays };
  }
  let bestWeek: ProjectAnalytics["records"]["best_week"] = null;
  for (const [start, words] of weeks) {
    if (words > 0 && (!bestWeek || words > bestWeek.words)) bestWeek = { start, words };
  }
  return { best_day: bestDay, best_week: bestWeek, longest_run: longestRun };
}

export const getProjectAnalytics: Handler = async (req, env, p) => {
  await requireProject(env, p.id);
  const params = new URL(req.url).searchParams;
  const q = params.get("today");
  const today = isDay(q) ? q : now().slice(0, 10);
  const range = parseRange(params.get("range"));
  let since: string;
  if (range === "all") {
    const first = await env.DB.prepare("SELECT MIN(day) AS day FROM daily_words WHERE project_id = ?")
      .bind(p.id).first<{ day: string | null }>();
    since = first?.day && first.day < today ? first.day : today;
  } else {
    since = shiftDay(today, -(range - 1));
  }
  // Target pace always looks at the last 30 days, whatever the range.
  const recentSince = shiftDay(today, -29);
  const fetchSince = since < recentSince ? since : recentSince;
  const bucket: ProjectAnalytics["bucket"] = range === 30 || range === 90 ? "day"
    : range === 365 ? "week"
    : (Date.parse(mondayOf(today)) - Date.parse(mondayOf(since))) / (7 * DAY_MS) + 1 <= MAX_WEEKS ? "week"
    : "month";

  const [project, projectWords, { results: fetched }, { results: chapterRows }, { results: weekdayRows }, { results: hourRows }, firstActivity, { results: activityRows }, { results: sessionRows }] =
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
      ).bind(p.id, fetchSince, today).all<{ day: string; words: number; revised: number }>(),
      env.DB.prepare(
        // Open notes are counted in one grouped pass rather than once per chapter.
        `SELECT chapters.id, chapters.title, chapters.word_count, chapters.revision_status, chapters.updated_at,
          COALESCE(notes.open_notes, 0) AS open_notes
          FROM chapters
          LEFT JOIN (
            SELECT chapter_id, COUNT(*) AS open_notes FROM margin_notes
              WHERE resolved_at IS NULL AND chapter_id IN (SELECT id FROM chapters WHERE project_id = ?)
              GROUP BY chapter_id
          ) AS notes ON notes.chapter_id = chapters.id
          WHERE chapters.project_id = ? AND chapters.deleted_at IS NULL ORDER BY chapters.position`,
      ).bind(p.id, p.id).all<Omit<ProjectAnalytics["chapters"][number], "stalled">>(),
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
      env.DB.prepare("SELECT MIN(day) AS day FROM writing_activity WHERE project_id = ?")
        .bind(p.id).first<{ day: string | null }>(),
      // Rows whose chapter has since been deleted come back with a null title.
      env.DB.prepare(
        `SELECT writing_activity.chapter_id, chapters.title, chapters.position,
          SUM(writing_activity.words) AS words, SUM(writing_activity.revised) AS revised,
          COUNT(*) AS saves, MAX(writing_activity.occurred_at) AS last_at
          FROM writing_activity
          LEFT JOIN chapters ON chapters.id = writing_activity.chapter_id AND chapters.deleted_at IS NULL
          WHERE writing_activity.project_id = ? AND writing_activity.day >= ? AND writing_activity.day <= ?
          GROUP BY writing_activity.chapter_id`,
      ).bind(p.id, since, today).all<ActivityRow>(),
      // One row per sitting, numbered in SQL so All time never loads every save. Saves from the
      // day before `since` are read too, so a sitting that began then isn't counted as starting
      // in the range. Gaps are compared in whole milliseconds: julianday() differences carry
      // floating-point error, which would split sittings exactly 30 minutes apart.
      env.DB.prepare(
        `WITH saves AS (
            SELECT id, occurred_at, day, words, revised,
              ROUND((julianday(occurred_at) - julianday(LAG(occurred_at) OVER (ORDER BY occurred_at, id))) * 86400000) AS gap_ms
              FROM writing_activity WHERE project_id = ? AND day >= ? AND day <= ?
          ), numbered AS (
            SELECT *, SUM(CASE WHEN gap_ms IS NULL OR gap_ms > ${SESSION_GAP_MINUTES * 60_000} THEN 1 ELSE 0 END)
              OVER (ORDER BY occurred_at, id ROWS UNBOUNDED PRECEDING) AS session
              FROM saves
          )
          SELECT MIN(occurred_at) AS started_at, MAX(occurred_at) AS ended_at, MIN(day) AS day,
            SUM(words) AS words, SUM(revised) AS revised, COUNT(*) AS saves
            FROM numbered GROUP BY session HAVING MIN(day) >= ?`,
      ).bind(p.id, shiftDay(since, -1), today, since).all<SessionRow>(),
    ]);

  const daily = fetched.filter((d) => d.day >= since);
  const periodWords = daily.reduce((sum, d) => sum + d.words, 0);
  const periodRevised = daily.reduce((sum, d) => sum + d.revised, 0);
  const positiveDays = daily.filter((d) => d.words > 0);
  const average = positiveDays.length
    ? Math.round(positiveDays.reduce((sum, d) => sum + d.words, 0) / positiveDays.length)
    : 0;

  const recent = fetched.filter((d) => d.day >= recentSince);
  const recentWords = recent.reduce((sum, d) => sum + d.words, 0);
  const recentPositive = recent.filter((d) => d.words > 0);
  const recentAverage = recentPositive.length
    ? Math.round(recentPositive.reduce((sum, d) => sum + d.words, 0) / recentPositive.length)
    : 0;

  let projectedDate: string | null = null;
  const remaining = (project?.target_words ?? 0) - (projectWords?.words ?? 0);
  if (project?.target_words && remaining > 0 && recentAverage > 0) {
    const daysNeeded = Math.ceil(remaining / recentAverage);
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
      recent_weekly: recent.length ? Math.round(recentWords * 7 / 30) + 0 : null,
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
    range,
    since,
    bucket,
    patterns_since: firstActivity?.day ?? null,
    project_words: projectWords?.words ?? 0,
    target_words: project?.target_words ?? null,
    target_date: project?.target_date ?? null,
    period_words: periodWords,
    period_revised: periodRevised,
    active_days: positiveDays.length,
    average_per_active_day: average,
    projected_date: projectedDate,
    deadline_pace: deadlinePace,
    days: bucketDays(daily, since, today, bucket),
    chapters,
    weekday,
    hours,
    chapter_activity: chapterActivity(activityRows),
    sessions: writingSessions(sessionRows),
    records: writingRecords(daily),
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

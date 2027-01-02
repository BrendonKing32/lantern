import type { BookLength } from "./types";

// How the book grew (docs/design/book-length.md): the book's length at the end of each day, worked out
// from the word counts History already keeps.

/** A chapter of the novel, deleted ones included. */
export interface LengthChapter {
  id: string;
  word_count: number;
  version: number;
  created_at: string;
  /** When its text was last written. */
  updated_at: string;
  deleted_at: string | null;
}

/** One of a chapter's copies in History. */
export interface LengthCopy {
  chapter_id: string;
  /** The version of the chapter the copy was made of. */
  version: number;
  word_count: number;
  created_at: string;
}

export interface LengthMilestone {
  id: string;
  name: string;
  word_count: number;
  created_at: string;
}

/** With more days than this, the points are a week apart. */
export const MAX_DAY_POINTS = 400;

const DAY = 86_400_000;

/** `day` moved by a number of calendar days. */
export const addDays = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);

/** The calendar of a time zone. Throws a `RangeError` for a zone this runtime doesn't know. */
export function zoneCalendar(timeZone: string) {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone, calendar: "gregory", numberingSystem: "latn", hourCycle: "h23",
    year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
  });
  /** What the clocks there show, as if it were UTC. */
  const clock = (at: number) => {
    const part: Record<string, number> = {};
    for (const { type, value } of format.formatToParts(at)) part[type] = Number(value);
    return Date.UTC(part.year, part.month - 1, part.day, part.hour, part.minute, part.second);
  };
  const dayOf = (at: number) => new Date(clock(at)).toISOString().slice(0, 10);
  /**
   * The moment `day` begins. Where the clocks skip midnight that is the first moment after the gap, and
   * where they go back over midnight, the later one. A day the zone skipped begins when the next does.
   */
  const startOf = (day: string) => {
    const midnight = Date.parse(`${day}T00:00:00Z`);
    const starts = [midnight - DAY, midnight + DAY].map((near) => midnight - (clock(near) - near)).sort((a, b) => a - b);
    return dayOf(starts[0]) >= day ? starts[0] : starts[1];
  };
  return { dayOf, startOf };
}

/**
 * The book's length at each of `ends`, which must be in order. `copies` must be in the order they were
 * made. Each chapter's copies are gone through once.
 *
 * A copy holds the text as it was just before it was replaced, so a chapter's length at a moment is
 * that of its first copy made from then on, or its length now when there is none.
 */
export function lengthsAt(chapters: LengthChapter[], copies: LengthCopy[], ends: number[]): number[] {
  const byChapter = new Map<string, { at: number; words: number }[]>();
  const known = new Map<string, number>();
  for (const copy of copies) {
    // A replacement in a chapter with unsaved writing keeps two copies of one version: the saved text, then
    // the writing that was never the chapter's. So every copy of a version counts as the first of them.
    const version = `${copy.chapter_id}:${copy.version}`;
    const words = known.get(version) ?? copy.word_count;
    known.set(version, words);
    const list = byChapter.get(copy.chapter_id);
    const row = { at: Date.parse(copy.created_at), words };
    if (list) list.push(row);
    else byChapter.set(copy.chapter_id, [row]);
  }

  const totals = ends.map(() => 0);
  for (const chapter of chapters) {
    const made = byChapter.get(chapter.id) ?? [];
    // Blank text isn't copied. So a chapter that has been saved and has no copy was blank until its last save.
    const from = Date.parse(chapter.version > 0 && made.length === 0 ? chapter.updated_at : chapter.created_at);
    const until = chapter.deleted_at === null ? Infinity : Date.parse(chapter.deleted_at);
    let next = 0;
    for (let i = 0; i < ends.length; i++) {
      if (from >= ends[i]) continue;
      if (until < ends[i]) break;
      while (next < made.length && made[next].at < ends[i]) next++;
      totals[i] += next < made.length ? made[next].words : chapter.word_count;
    }
  }
  return totals;
}

/** The novel's length by day or week in the writer's time zone, up to `now`, with its milestones. */
export function bookLength(input: {
  projectCreatedAt: string;
  chapters: LengthChapter[];
  copies: LengthCopy[];
  /** Oldest first. */
  milestones: LengthMilestone[];
  timeZone: string;
  now: number;
}): BookLength {
  const { chapters, copies, now } = input;
  const { dayOf, startOf } = zoneCalendar(input.timeZone);
  const today = dayOf(now);

  // A novel restored from a ZIP keeps the dates in the file, which may not be dates at all.
  const firstChapter = chapters.map((chapter) => Date.parse(chapter.created_at)).filter((at) => !Number.isNaN(at))
    .reduce((first, at) => Math.min(first, at), Infinity);
  const begun = Math.max(0, Date.parse(input.projectCreatedAt) || 0, firstChapter === Infinity ? 0 : firstChapter);
  const since = dayOf(Math.min(now, begun || now));

  const span = daysBetween(since, today);
  const bucket = span + 1 > MAX_DAY_POINTS ? "week" : "day";
  const days: string[] = [];
  for (let n = 0; n < span; n += bucket === "week" ? 7 : 1) {
    const day = addDays(since, n);
    // Leave out a day the time zone skipped.
    if (dayOf(startOf(day)) === day) days.push(day);
  }
  days.push(today);

  const months: string[] = [];
  const monthEnds: string[] = [];
  for (let first = `${since.slice(0, 7)}-01`; first <= today; ) {
    const nextMonth = `${addDays(first, 31).slice(0, 7)}-01`;
    months.push(first.slice(0, 7));
    monthEnds.push(addDays(nextMonth, -1) < today ? addDays(nextMonth, -1) : today);
    first = nextMonth;
  }

  const at = (list: string[]) => lengthsAt(chapters, copies, list.map((day) => startOf(addDays(day, 1))));
  const words = at(days);
  const monthWords = at(monthEnds);
  return {
    bucket,
    points: days.map((day, i) => ({ day, words: words[i] })),
    months: months.map((month, i) => ({ month, words: monthWords[i] })),
    milestones: input.milestones.map(({ id, name, word_count, created_at }) => ({ id, name, day: dayOf(Date.parse(created_at)), words: word_count })),
    since,
  };
}

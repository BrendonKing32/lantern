// When a scene happens in the story, read from the words a writer types on its card. Shared by the
// editor, the Worker and the connector so they always agree. See docs/design/timeline.md, 4.2.

export interface StoryTime {
  kind: "date" | "day";
  /** Minutes since 0001-01-01 00:00 (proleptic Gregorian) for dates, or since the start of Day 1. */
  at: number;
  /** Whether a time of day was given: none, a part of the day ("evening"), or a clock time. */
  precision: "day" | "part" | "minute";
}

export const DAY = 1440;

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const NUMBER_WORDS = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve",
  "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty"];
const PARTS: Record<string, number> = {
  dawn: 6 * 60, morning: 9 * 60, noon: 12 * 60, midday: 12 * 60, afternoon: 15 * 60,
  dusk: 18 * 60, evening: 19 * 60, night: 22 * 60, midnight: 0,
};

const isLeap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
export const monthDays = (y: number, m: number) => [31, isLeap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];

/** Days since 1970-01-01 for a proleptic Gregorian date (Howard Hinnant's days_from_civil). */
function unixDays(y: number, m: number, d: number): number {
  const yy = m <= 2 ? y - 1 : y;
  const era = Math.floor(yy / 400);
  const yoe = yy - era * 400;
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

/** The inverse: a date from days since 1970-01-01. */
function unixCivil(days: number): { y: number; m: number; d: number } {
  const z = days + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  return { y: era * 400 + yoe + (m <= 2 ? 1 : 0), m, d };
}

const EPOCH = unixDays(1, 1, 1);
/** Days from 0001-01-01 (day 0). */
export const daysFromCivil = (y: number, m: number, d: number) => unixDays(y, m, d) - EPOCH;
export const civilFromDays = (days: number) => unixCivil(days + EPOCH);

/** 0 for Monday. 0001-01-01 was a Monday in the proleptic Gregorian calendar. */
const weekday = (days: number) => ((days % 7) + 7) % 7;

export function monthNumber(word: string): number | null {
  const i = MONTHS.findIndex((m) => m === word || (word.length >= 3 && m.startsWith(word) && (word.length === 3 || word === m)));
  return i === -1 ? null : i + 1;
}

/** A time of day anywhere in the rest of the text: a clock time or a part of the day. */
function timeOfDay(rest: string): { minutes: number; precision: "part" | "minute" } | null | undefined {
  const clock = /(?:^|[\s,])(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.?|p\.m\.?)?(?=$|[\s,.])/.exec(rest);
  if (clock && (clock[2] !== undefined || clock[3] !== undefined)) {
    let hours = Number(clock[1]);
    const minutes = clock[2] === undefined ? 0 : Number(clock[2]);
    const meridiem = clock[3]?.replace(/\./g, "");
    if (minutes > 59) return undefined;
    if (meridiem) {
      if (hours < 1 || hours > 12) return undefined;
      hours = (hours % 12) + (meridiem === "pm" ? 12 : 0);
    } else if (hours > 23) return undefined;
    return { minutes: hours * 60 + minutes, precision: "minute" };
  }
  const part = /\b(dawn|morning|noon|midday|afternoon|dusk|evening|night|midnight)\b/.exec(rest);
  if (part) return { minutes: PARTS[part[1]], precision: "part" };
  return null;
}

function finish(kind: StoryTime["kind"], dayStart: number, rest: string): StoryTime | null {
  const time = timeOfDay(rest);
  if (time === undefined) return null;
  return { kind, at: dayStart + (time?.minutes ?? 0), precision: time?.precision ?? "day" };
}

function date(y: number, m: number | null, d: number, weekdayWord: string | undefined, rest: string): StoryTime | null {
  if (!m || m < 1 || m > 12 || y < 1 || y > 9999 || d < 1 || d > monthDays(y, m)) return null;
  const days = daysFromCivil(y, m, d);
  if (weekdayWord) {
    const named = WEEKDAYS.findIndex((w) => w === weekdayWord || w.slice(0, 3) === weekdayWord);
    if (named !== weekday(days)) return null; // the writer named the wrong weekday: show it as unplaced
  }
  return finish("date", days * DAY, rest);
}

/**
 * Read a story time: a date (`1888-06-14`, `14 June 1888`, `June 14, 1888`, optionally after a
 * weekday that must be right), or a day number (`Day 3`, `day three`), optionally followed by a
 * time of day (`21:30`, `9:30 pm`, `9pm`, `evening`). Returns null for anything else.
 */
export function parseStoryTime(text: string): StoryTime | null {
  const t = text.trim().toLowerCase().replace(/\.$/, "").replace(/\s+/g, " ");
  if (!t) return null;
  let m = /^(\d{1,4})-(\d{1,2})-(\d{1,2})(?=$|[\s,t])(.*)$/.exec(t);
  if (m) return date(Number(m[1]), Number(m[2]), Number(m[3]), undefined, m[4]);
  const wd = /^(monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun),?\s+(.*)$/.exec(t);
  const weekdayWord = wd?.[1];
  const body = wd ? wd[2] : t;
  // These patterns only claim the text when their word is a month ("Day 3, 12 pm" isn't a date).
  m = /^(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]+),?\s+(\d{1,4})(?=$|[\s,])(.*)$/.exec(body);
  if (m && monthNumber(m[2])) return date(Number(m[3]), monthNumber(m[2]), Number(m[1]), weekdayWord, m[4]);
  m = /^([a-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{1,4})(?=$|[\s,])(.*)$/.exec(body);
  if (m && monthNumber(m[1])) return date(Number(m[3]), monthNumber(m[1]), Number(m[2]), weekdayWord, m[4]);
  if (wd) return null;
  m = /^day\s+(\d{1,6}|[a-z]+)(?=$|[\s,])(.*)$/.exec(t);
  if (m) {
    const n = /^\d+$/.test(m[1]) ? Number(m[1]) : NUMBER_WORDS.indexOf(m[1]) + 1;
    // "Day three hundred" is not Day 3: larger numbers must be written in figures.
    if (n < 1 || /^\s+(hundred|thousand)\b/.test(m[2])) return null;
    return finish("day", (n - 1) * DAY, m[2]);
  }
  return null;
}

const UNITS: Record<string, number> = { minute: 1, min: 1, hour: 60, hr: 60, day: DAY, week: 7 * DAY };

/** Read a duration: `2 hours`, `90 minutes`, `an hour`, `half an hour`, `a day`, `3 weeks`. */
export function parseDuration(text: string): number | null {
  const t = text.trim().toLowerCase().replace(/\.$/, "").replace(/\s+/g, " ");
  if (t === "half an hour") return 30;
  const m = /^(\d+(?:\.\d+)?|an?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s*(minute|min|hour|hr|day|week)s?$/.exec(t);
  if (!m) return null;
  const n = /^\d/.test(m[1]) ? Number(m[1]) : m[1] === "a" || m[1] === "an" ? 1 : NUMBER_WORDS.indexOf(m[1]) + 1;
  const minutes = Math.round(n * UNITS[m[2]]);
  return minutes > 0 ? minutes : null;
}

const pad = (n: number) => String(n).padStart(2, "0");
const clock = (minutes: number) => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
const titleCase = (w: string) => w[0].toUpperCase() + w.slice(1);
export const monthName = (m: number) => titleCase(MONTHS[m - 1]);

/** How Lantern read a story time, for hints and checks: "Day 3, 19:00", "Thursday 14 June 1888". */
export function formatStoryTime(time: StoryTime): string {
  const day = Math.floor(time.at / DAY);
  const minutes = time.at - day * DAY;
  const when = time.precision === "day" ? "" : `, ${clock(minutes)}`;
  if (time.kind === "day") return `Day ${day + 1}${when}`;
  const { y, m, d } = civilFromDays(day);
  return `${titleCase(WEEKDAYS[weekday(day)])} ${d} ${monthName(m)} ${y}${when}`;
}

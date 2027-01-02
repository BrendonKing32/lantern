// How old a character is in a scene, from **Born** on their Story Guide entry and the scene's story
// time. Worked out each time it's shown, never stored. See docs/design/ages.md.

import { cardNames, type NameResolver } from "./sceneNames";
import { civilFromDays, DAY, daysFromCivil, monthDays, monthName, monthNumber, parseStoryTime } from "./storyTime";
import type { GuideEntry, SceneMeta } from "./types";

/** The most **Born** holds. */
export const MAX_BORN_CHARS = 80;

export type Born =
  /** The first and last days it could have been, from 0001-01-01 as in storyTime.ts. */
  | { kind: "date"; earliest: number; latest: number }
  /** An age on a day, counted from Day 1 as 0. */
  | { kind: "day"; age: number; day: number };

/** The youngest and oldest they could be. In months when the oldest is under two years. */
export interface AgeRange { from: number; to: number; unit: "years" | "months" }
export type Age = AgeRange | "not born";

type StoryDate = Pick<SceneMeta, "story_kind" | "story_at">;

/** What an age needs from a scene card. A series timeline's cards have it too. */
export type DatedCard = StoryDate & Pick<SceneMeta, "pov" | "location" | "characters">;

const FULL_DATE = /^(?:\d{1,4}-\d{1,2}-\d{1,2}|(?:[a-z]+,? )?(?:\d{1,2}(?:st|nd|rd|th)? [a-z]+|[a-z]+ \d{1,2}(?:st|nd|rd|th)?),? \d{1,4})$/;

const months = (y: number, m: number, lastMonth = m): Born | null =>
  y < 1 || m < 1 || lastMonth > 12 ? null
    : { kind: "date", earliest: daysFromCivil(y, m, 1), latest: daysFromCivil(y, lastMonth, monthDays(y, lastMonth)) };

/**
 * Read when someone was born: a year (`1862`), a month and year, a full date as on a scene card, or an
 * age on a day (`34 on Day 1`). Null for anything else, even when part of it could be read.
 *
 * A year on its own or after a month needs three figures or more (`0062` for 62), as "34" is likelier
 * an age and "June 14" a birthday with no year.
 */
export function parseBorn(text: string): Born | null {
  const t = text.trim().toLowerCase().replace(/\.$/, "").replace(/\s+/g, " ");
  let m = /^(\d{3,4})$/.exec(t);
  if (m) return months(Number(m[1]), 1, 12);
  m = /^(\d{3,4})-(\d{1,2})$/.exec(t);
  if (m) return months(Number(m[1]), Number(m[2]));
  m = /^([a-z]+),? (\d{3,4})$/.exec(t);
  if (m) return months(Number(m[2]), monthNumber(m[1]) ?? 0);
  m = /^(\d{1,4}) on (day (?:\d+|[a-z]+))$/.exec(t);
  if (m) {
    const day = parseStoryTime(m[2]);
    return day && { kind: "day", age: Number(m[1]), day: day.at / DAY };
  }
  const date = FULL_DATE.test(t) ? parseStoryTime(t) : null;
  return date?.kind === "date" ? { kind: "date", earliest: date.at / DAY, latest: date.at / DAY } : null;
}

/** How Lantern read **Born**: "14 June 1862", "June 1862", "the year 1862", "34 on Day 1". */
export function formatBorn(born: Born): string {
  if (born.kind === "day") return `${born.age} on Day ${born.day + 1}`;
  const first = civilFromDays(born.earliest);
  if (born.earliest === born.latest) return `${first.d} ${monthName(first.m)} ${first.y}`;
  return civilFromDays(born.latest).m === first.m ? `${monthName(first.m)} ${first.y}` : `the year ${first.y}`;
}

/** Whole months from one day to a later one. From 29 February, a year is up on 1 March in other years. */
function monthsBetween(from: number, to: number): number {
  const a = civilFromDays(from), b = civilFromDays(to);
  return (b.y - a.y) * 12 + b.m - a.m - (b.d < a.d ? 1 : 0);
}

const YEAR_DAYS = 365.25;

/** How old they are at a scene's `story_kind` and `story_at`. Null when the two can't be compared. */
export function ageAt(born: Born, scene: StoryDate): Age | null {
  if (scene.story_at === null || scene.story_kind !== born.kind) return null;
  const day = Math.floor(scene.story_at / DAY);
  let from: number, to: number; // in months
  if (born.kind === "date") {
    if (day < born.earliest) return "not born";
    from = day < born.latest ? 0 : monthsBetween(born.latest, day);
    to = monthsBetween(born.earliest, day);
    if (to >= 24) return { from: Math.floor(from / 12), to: Math.floor(to / 12), unit: "years" };
  } else {
    // The birthday could be any day of the year, so the fewest and most that can have passed by then.
    const passed = day - born.day;
    const oldest = born.age + Math.ceil(passed / YEAR_DAYS);
    if (oldest < 0) return "not born";
    if (oldest >= 2) return { from: Math.max(0, born.age + Math.floor(passed / YEAR_DAYS)), to: oldest, unit: "years" };
    from = Math.max(0, born.age * 12 + Math.floor(passed / (YEAR_DAYS / 12)));
    to = born.age * 12 + 11 + Math.ceil(passed / (YEAR_DAYS / 12));
  }
  return { from, to, unit: "months" };
}

/** "26", "25 or 26", "7 months", "2 to 14 months", "under 3 months" or "not born yet". */
export function formatAge(age: Age): string {
  if (age === "not born") return "not born yet";
  const { from, to, unit } = age;
  if (unit === "months" && from === 0) return to === 0 ? "under a month" : `under ${to + 1} months`;
  const range = from === to ? `${to}` : `${from} ${to - from === 1 ? "or" : "to"} ${to}`;
  return unit === "years" ? range : `${range} ${to === 1 ? "month" : "months"}`;
}

/** An entry's age in a scene, or null when it isn't a character or can't be worked out. */
export function entryAge(entry: GuideEntry | null, scene: StoryDate): Age | null {
  // A copy kept on the device from before there was a Born has none.
  const born = entry?.kind === "character" && entry.born ? parseBorn(entry.born) : null;
  return born && ageAt(born, scene);
}

/** Whether a card names someone, as **POV** or in **Characters**, before they were born. */
export function namesUnborn(scene: DatedCard, resolve: NameResolver): boolean {
  const { pov, characters } = cardNames(scene);
  return [pov, ...characters].some((typed) => entryAge(resolve(typed).entry, scene) === "not born");
}

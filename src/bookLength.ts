import type { BookLength } from "../shared/types";
import { countOf } from "./bookStructure";
import { recordDay } from "./components/WritingRecords";

// The words and the layout of **How the book grew** in Analytics → Book.

type Point = BookLength["points"][number];

/** "Mar 14: 41,200 words", or "Week to Mar 14: …" when the points are a week apart. */
export function pointLine(length: BookLength, index: number): string {
  const { day, words } = length.points[index];
  return `${length.bucket === "week" && index > 0 ? "Week to " : ""}${recordDay(day)}: ${countOf(words, "word")}`;
}

/** Whether there is anything to draw yet: 2 days or more, with words on one of them. */
export const hasGrown = (length: BookLength) => length.points.length > 1 && length.points.some((point) => point.words > 0);

/** The step between two points that changed the length most; the first of them when several did. */
export function biggestChange(points: Point[]): { day: string; words: number } | null {
  let biggest: { day: string; words: number } | null = null;
  for (let i = 1; i < points.length; i++) {
    const words = points[i].words - points[i - 1].words;
    if (words !== 0 && Math.abs(words) > Math.abs(biggest?.words ?? 0)) biggest = { day: points[i].day, words };
  }
  return biggest;
}

/** What the line says, in words. */
export function changeLine(length: BookLength): string {
  const first = length.points[0].words;
  const last = length.points[length.points.length - 1].words;
  const start = recordDay(length.points[0].day);
  const overall = first === last
    ? `${countOf(last, "word")}, the same as on ${start}.`
    : `From ${first.toLocaleString("en-US")} to ${countOf(last, "word")} since ${start}.`;
  const change = biggestChange(length.points);
  if (!change) return overall;
  const week = length.bucket === "week";
  return `${overall} Biggest ${week ? "week" : "day"}'s change: ${countOf(Math.abs(change.words), "word")} ${change.words > 0 ? "added" : "removed"} ${week ? "in the week to" : "on"} ${recordDay(change.day)}.`;
}

/** A milestone's length beside that of the one before it. */
export function differenceLine(words: number, before: number): string {
  const by = words - before;
  return by === 0 ? "the same as the one before" : `${Math.abs(by).toLocaleString("en-US")} ${by > 0 ? "more" : "fewer"} than the one before`;
}

/** Round figures up the side: 0, then two to five steps that reach `most`. */
export function lengthTicks(most: number): number[] {
  const rough = Math.max(1, most) / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = Math.max(1, [1, 2, 2.5, 5, 10].map((n) => n * power).find((n) => n >= rough && (n < 1 || Number.isInteger(n)))!);
  return Array.from({ length: Math.ceil(Math.max(1, most) / step) + 1 }, (_, i) => i * step);
}

export interface NamePlace {
  id: string;
  name: string;
  /** Where the middle of the name goes. */
  x: number;
}

const LETTER = 6.4; // about the width of a letter in the chart's small text
const LONGEST_NAME = 24;

/**
 * Milestone names that fit in one row above the chart, each over its diamond and inside `from`–`to`.
 * From left to right, a name that would run into the last one is left out.
 */
export function placeNames(milestones: { id: string; name: string; x: number }[], from: number, to: number): NamePlace[] {
  const placed: NamePlace[] = [];
  let end = -Infinity;
  for (const { id, name, x } of [...milestones].sort((a, b) => a.x - b.x)) {
    const letters = [...name];
    const shown = letters.length > LONGEST_NAME ? `${letters.slice(0, LONGEST_NAME - 1).join("").trimEnd()}…` : name;
    const half = ([...shown].length * LETTER) / 2;
    const middle = Math.max(from + half, Math.min(to - half, x));
    if (middle - half < end) continue;
    placed.push({ id, name: shown, x: middle });
    end = middle + half + 8;
  }
  return placed;
}

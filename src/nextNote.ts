import type { NextNote } from "../shared/types";
import { ApiError } from "./api";
import * as schema from "./schemas";
import { nullable } from "./validate";
import { localDay } from "./when";

// The note left for next time (docs/design/next-time-note.md).

export const NOTE_NEEDS_CONNECTION = "Your note needs a connection. Reconnect and try again.";

/** What's typed in the box and not saved yet. */
export interface NoteDraft {
  text: string;
  /** The note it changes, as the server knows it, or null for a new one. */
  was: string | null;
  /** The chapter it was written in. Left out when the note keeps the one it has. */
  chapterId?: string;
  /** What another device changed the note to, or null if it marked it done. Set once a save finds out. */
  newer?: NextNote | null;
}

/**
 * What outlasts leaving the novel, for as long as the page is open: whether the note is put away, and
 * what's typed in the box. A reload or a new tab starts again.
 */
interface Kept {
  hidden: boolean;
  draft: NoteDraft | null;
}
const kept = new Map<string, Kept>();
export const keptNote = (projectId: string): Kept => kept.get(projectId) ?? { hidden: false, draft: null };
export const keepNote = (projectId: string, change: Partial<Kept>) => void kept.set(projectId, { ...keptNote(projectId), ...change });

/** The note as another device left it, if that's why a change was refused; null if it's gone. */
export function newerNote(e: unknown): NextNote | null | undefined {
  if (!(e instanceof ApiError) || e.data?.code !== "note_changed") return undefined;
  try {
    return nullable(schema.nextNote)(e.data.next_note, "next_note");
  } catch {
    return undefined;
  }
}

const count = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"} ago`;

/** How long ago the note was left: "3 days ago", or its date after a month. */
export function leftAgo(iso: string, now = new Date()): string {
  const then = new Date(iso);
  const minutes = Math.floor((now.getTime() - then.getTime()) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return count(minutes, "minute");
  const days = Math.round((Date.parse(localDay(now)) - Date.parse(localDay(then))) / 86_400_000);
  if (days < 1 || minutes < 12 * 60) return count(Math.floor(minutes / 60), "hour");
  if (days === 1) return "yesterday";
  if (days <= 30) return count(days, "day");
  return `on ${then.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}`;
}

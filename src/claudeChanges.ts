import type { ClaudeChange } from "../shared/types";
import { localDay } from "./when";

export interface ChangeDay {
  /** The writer's local date, YYYY-MM-DD. */
  day: string;
  /** Each row holds the same change to the same thing, newest first. */
  rows: ClaudeChange[][];
}

/**
 * The changes by day, with repeats of the same change to the same thing in one row. A row sits
 * where its newest change was, even when changes to other things came in between.
 */
export function changesByDay(changes: ClaudeChange[]): ChangeDay[] {
  const days = new Map<string, Map<string, ClaudeChange[]>>();
  for (const change of changes) {
    const day = localDay(new Date(change.created_at));
    const rows = days.get(day) ?? new Map<string, ClaudeChange[]>();
    days.set(day, rows);
    // The summary carries the name, so a change made under an earlier name keeps its own row.
    const key = JSON.stringify([change.target_kind, change.target_id, change.action, change.summary]);
    const row = rows.get(key);
    if (row) row.push(change);
    else rows.set(key, [change]);
  }
  return [...days].map(([day, rows]) => ({ day, rows: [...rows.values()] }));
}

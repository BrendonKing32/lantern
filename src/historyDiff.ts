import { diffLines, diffWords, diffWordsWithSpace } from "diff";
import { countWords } from "../shared/wordcount";

/** A run of text within a changed line; `changed` runs are the words that differ. */
export interface DiffSpan {
  text: string;
  changed: boolean;
}

export type HistoryDiffRow =
  /** Unchanged lines left out between changes. */
  | { kind: "unchanged"; count: number }
  /** An unchanged line shown next to a change, for context. */
  | { kind: "context"; text: string }
  /** `spans` is set when the line is one half of a changed line: the old or new wording of it. */
  | { kind: "added" | "removed"; text: string; spans?: DiffSpan[] };

export interface DiffCounts {
  added: number;
  removed: number;
  changed: number;
}

export type HistoryDiff =
  | { kind: "identical" | "too-large" }
  | { kind: "changes"; rows: HistoryDiffRow[]; counts: DiffCounts; truncated: boolean };

const MAX_ROWS = 300;
const MAX_TEXT = 60_000;
/** Non-blank unchanged lines shown on each side of a change. */
const CONTEXT = 2;
/** How far ahead to look for the new wording of a removed line. */
const PAIR_LOOKAHEAD = 5;
/** Share of a line that must survive for it to count as changed rather than replaced. */
const SIMILAR = 0.4;
/** Lines longer than this are never word-compared, to keep the comparison quick. */
const MAX_PAIR_LENGTH = 5_000;

export function countChangedWords(before: string, after: string): { added: number; removed: number } | null {
  const changes = diffWords(before, after, { timeout: 500, maxEditLength: 4_000 });
  if (!changes) return null;
  return changes.reduce((totals, change) => {
    if (change.added) totals.added += countWords(change.value);
    if (change.removed) totals.removed += countWords(change.value);
    return totals;
  }, { added: 0, removed: 0 });
}


const splitLines = (value: string) => value.replace(/\n$/, "").split("\n");
const isBlank = (line: string) => line.trim() === "";
const visible = (text: string) => text.replace(/\s+/g, "").length;

/** The old and new wording of a line, with the differing words marked, or null if the lines aren't alike. */
function pairSpans(before: string, after: string): { removed: DiffSpan[]; added: DiffSpan[] } | null {
  if (isBlank(before) || isBlank(after)) return null;
  if (before.length > MAX_PAIR_LENGTH || after.length > MAX_PAIR_LENGTH) return null;
  const changes = diffWordsWithSpace(before, after, { timeout: 200, maxEditLength: 1_000 });
  if (!changes) return null;
  let kept = 0;
  const removed: DiffSpan[] = [];
  const added: DiffSpan[] = [];
  for (const change of changes) {
    if (!change.added) removed.push({ text: change.value, changed: !!change.removed });
    if (!change.removed) added.push({ text: change.value, changed: !!change.added });
    if (!change.added && !change.removed) kept += visible(change.value);
  }
  if (kept / Math.max(visible(before), visible(after), 1) < SIMILAR) return null;
  return { removed, added };
}

type Line =
  | { kind: "context"; text: string }
  | { kind: "added" | "removed"; text: string; spans?: DiffSpan[] };

/** Removed and added lines of one change, with each removed line next to its new wording where there is one. */
function hunkLines(removed: string[], added: string[], counts: DiffCounts): Line[] {
  const out: Line[] = [];
  let next = 0;
  for (const before of removed) {
    let match = -1;
    let spans: ReturnType<typeof pairSpans> = null;
    for (let k = next; k < Math.min(added.length, next + PAIR_LOOKAHEAD); k++) {
      spans = pairSpans(before, added[k]);
      if (spans) {
        match = k;
        break;
      }
    }
    if (match === -1 || !spans) {
      out.push({ kind: "removed", text: before });
      counts.removed++;
      continue;
    }
    for (; next < match; next++) {
      out.push({ kind: "added", text: added[next] });
      counts.added++;
    }
    out.push({ kind: "removed", text: before, spans: spans.removed });
    out.push({ kind: "added", text: added[match], spans: spans.added });
    counts.changed++;
    next = match + 1;
  }
  for (; next < added.length; next++) {
    out.push({ kind: "added", text: added[next] });
    counts.added++;
  }
  return out;
}

/** How many lines from the start (or end) of `lines` it takes to include `n` non-blank ones. */
function contextLength(lines: string[], n: number, fromEnd: boolean): number {
  let found = 0;
  for (let i = 0; i < lines.length; i++) {
    if (!isBlank(lines[fromEnd ? lines.length - 1 - i : i]) && ++found === n) return i + 1;
  }
  return lines.length;
}

export function compareHistory(snapshot: string, draft: string): HistoryDiff {
  if (snapshot === draft) return { kind: "identical" };

  const changes = diffLines(snapshot, draft, { timeout: 500, maxEditLength: 4_000 });
  if (!changes) return { kind: "too-large" };

  // Every line of the comparison, with unchanged stretches shortened to their edges.
  const counts: DiffCounts = { added: 0, removed: 0, changed: 0 };
  const items: (Line | { kind: "unchanged"; count: number })[] = [];
  for (let i = 0; i < changes.length; i++) {
    const change = changes[i];
    if (!change.added && !change.removed) {
      const lines = splitLines(change.value);
      const head = i === 0 ? 0 : contextLength(lines, CONTEXT, false);
      const tail = i === changes.length - 1 ? 0 : contextLength(lines, CONTEXT, true);
      if (head + tail >= lines.length) {
        for (const text of lines) items.push({ kind: "context", text });
        continue;
      }
      for (const text of lines.slice(0, head)) items.push({ kind: "context", text });
      items.push({ kind: "unchanged", count: lines.length - head - tail });
      for (const text of lines.slice(lines.length - tail)) items.push({ kind: "context", text });
      continue;
    }
    const removed: string[] = [];
    const added: string[] = [];
    for (; i < changes.length && (changes[i].added || changes[i].removed); i++) {
      (changes[i].added ? added : removed).push(...splitLines(changes[i].value));
    }
    i--;
    items.push(...hunkLines(removed, added, counts));
  }

  const rows: HistoryDiffRow[] = [];
  let remaining = MAX_TEXT;
  for (const item of items) {
    if (rows.length === MAX_ROWS) return { kind: "changes", rows, counts, truncated: true };
    if (item.kind === "unchanged") {
      rows.push(item);
      continue;
    }
    if (remaining === 0) return { kind: "changes", rows, counts, truncated: true };
    if (item.text.length > remaining) {
      rows.push({ kind: item.kind, text: item.text.slice(0, remaining) + "…" });
      return { kind: "changes", rows, counts, truncated: true };
    }
    rows.push(item);
    remaining -= item.text.length;
  }
  return { kind: "changes", rows, counts, truncated: false };
}

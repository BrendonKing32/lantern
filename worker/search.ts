import type { ChapterMeta } from "../shared/types";
import { chapterKey, chapterTextVersion } from "./db";
import type { Env } from "./env";
import { HttpError } from "./http";

// Literal search of saved chapter text, page by page and in reading order. The connector's
// search_book and the series search both use it, so they find the same matches the same way.

/** One page's limits: matches returned, chapters read and bytes read. */
export const SEARCH_LIMIT = 50;
export const SEARCH_CHAPTER_LIMIT = 20;
export const SEARCH_BYTE_LIMIT = 20 * 1024 * 1024;

/** A chapter to search, with its number in its own novel. */
export interface SearchBook { chapter: ChapterMeta; number: number; content: string }

/** One match: the line it's on (from 1) and where on that line it starts. */
export interface LineMatch { chapter: ChapterMeta; number: number; line: number; column: number; length: number; lineText: string }

/** Literal, line-by-line matches across chapters, in reading order. */
export function lineMatches(
  books: SearchBook[],
  query: string,
  matchCase: boolean,
  limit = SEARCH_LIMIT,
  /** Matches to pass over first (already returned by an earlier page); not counted in total. */
  skip = 0,
): { total: number; matches: LineMatch[] } {
  const needle = matchCase ? query : query.toLowerCase();
  const matches: LineMatch[] = [];
  let total = 0;
  let skipped = 0;
  for (const { chapter, number, content } of books) {
    content.split("\n").forEach((line, i) => {
      const hay = matchCase ? line : line.toLowerCase();
      let at = hay.indexOf(needle);
      while (at !== -1) {
        if (skipped < skip) {
          skipped++;
          at = hay.indexOf(needle, at + needle.length);
          continue;
        }
        total++;
        if (matches.length < limit) {
          matches.push({ chapter, number, line: i + 1, column: at, length: needle.length, lineText: line });
        }
        at = hay.indexOf(needle, at + needle.length);
      }
    });
  }
  return { total, matches };
}

/** Up to `before` and `after` characters of a match's line around it, marked with … where cut. */
export function lineExcerpt(match: Pick<LineMatch, "column" | "length" | "lineText">, before: number, after: number): string {
  const { column, length, lineText: line } = match;
  const start = Math.max(0, column - before);
  const end = Math.min(line.length, column + length + after);
  return `${start > 0 ? "…" : ""}${line.slice(start, end)}${end < line.length ? "…" : ""}`;
}

/** Literal, line-by-line matches across a book, in reading order, as search_book reports them. */
export function findMatches(books: SearchBook[], query: string, matchCase: boolean, limit = SEARCH_LIMIT, skip = 0) {
  const { total, matches } = lineMatches(books, query, matchCase, limit, skip);
  return {
    total,
    matches: matches.map((m) => ({
      chapter_id: m.chapter.id,
      chapter: m.number,
      title: m.chapter.title,
      line: m.line,
      text: lineExcerpt(m, 120, 120),
    })),
  };
}

/**
 * Where a paged search goes on: chapter index c (with its id, to notice a
 * reordered list), and s matches already returned from it. When the page
 * stopped inside a chapter, v pins that chapter's text version, so the rest of
 * its matches never come from a different save.
 */
export interface SearchCursor { q: string; c: number; id: string; v?: number; s: number }

/** Ties a cursor to the search it came from, so it can't continue a different one. */
export function searchFingerprint(...parts: (string | number | boolean)[]): string {
  let hash = 0x811c9dc5;
  for (const ch of parts.map((p) => typeof p === "boolean" ? (p ? 1 : 0) : p).join("\u0000")) {
    hash ^= ch.codePointAt(0)!;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

/** An opaque, URL-safe cursor. Its fields are ASCII ids, numbers and timestamps. */
export function encodeCursor(value: object): string {
  return btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The object in a cursor, or null if it isn't one. */
export function decodeCursor(value: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(atob(value.replace(/-/g, "+").replace(/_/g, "/")));
    return parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

/** A search cursor, or null when the value isn't one. */
export function asSearchCursor(value: string): SearchCursor | null {
  const cursor = decodeCursor(value) as SearchCursor | null;
  const whole = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
  if (!cursor || typeof cursor.q !== "string" || typeof cursor.id !== "string" || !whole(cursor.c) || !whole(cursor.s) ||
      (cursor.v !== undefined && !whole(cursor.v))) {
    return null;
  }
  return cursor;
}

export interface SearchPage {
  matches: LineMatch[];
  /** Matches from where this page started to the end of the last chapter it read. */
  total: number;
  /** Where the next page starts, or null when the search reached the end. */
  next: SearchCursor | null;
  stoppedBecause: "match_limit" | "chapter_limit" | "byte_limit" | null;
  chaptersScanned: number;
  bytesScanned: number;
}

/** What to say when a cursor no longer fits the chapters it was made for. */
export interface StaleCursorText {
  reordered: string;
  resaved: (title: string, index: number) => string;
}

/**
 * Read one page of a search through `list`, from chapter `start` (or from `from`, a cursor this
 * search returned). A page stops after the match, chapter or byte limit, always reading at least
 * one chapter, and never reads more of R2 than it needs.
 */
export async function searchPage(
  env: Env,
  list: { chapter: ChapterMeta; number: number }[],
  { searchId, query, matchCase, start, from, stale }: {
    searchId: string;
    query: string;
    matchCase: boolean;
    start: number;
    from: SearchCursor | null;
    stale: StaleCursorText;
  },
): Promise<SearchPage> {
  if (from && list[start]?.chapter.id !== from.id) throw new HttpError(409, stale.reordered);
  const matches: LineMatch[] = [];
  let total = 0;
  let bytesScanned = 0;
  let chaptersScanned = 0;
  let skip = from?.s ?? 0;
  let next: SearchCursor | null = null;
  let stoppedBecause: SearchPage["stoppedBecause"] = null;
  let index = start;
  for (; index < list.length; index++) {
    const { chapter, number } = list[index];
    if (matches.length >= SEARCH_LIMIT) { stoppedBecause = "match_limit"; break; }
    if (chaptersScanned >= SEARCH_CHAPTER_LIMIT) { stoppedBecause = "chapter_limit"; break; }
    const object = await env.BUCKET.get(chapterKey(chapter.project_id, chapter.id));
    const textVersion = chapterTextVersion(object, chapter.version) ?? chapter.version;
    if (from && index === start && from.v !== undefined && from.v !== textVersion) {
      throw new HttpError(409, stale.resaved(chapter.title, start));
    }
    const estimatedBytes = object?.size ?? 0;
    if (chaptersScanned > 0 &&
        (bytesScanned >= SEARCH_BYTE_LIMIT ||
          (estimatedBytes > 0 && bytesScanned + estimatedBytes > SEARCH_BYTE_LIMIT))) {
      stoppedBecause = "byte_limit";
      break;
    }
    const content = object ? await object.text() : "";
    const contentBytes = estimatedBytes || new TextEncoder().encode(content).length;
    const result = lineMatches([{ chapter, number, content }], query, matchCase, SEARCH_LIMIT - matches.length, skip);
    total += result.total;
    matches.push(...result.matches);
    bytesScanned += contentBytes;
    chaptersScanned++;
    if (result.matches.length < result.total) {
      // The match limit fell inside this chapter: continue from the next match in this same text.
      next = { q: searchId, c: index, id: chapter.id, v: textVersion, s: skip + result.matches.length };
      stoppedBecause = "match_limit";
      break;
    }
    skip = 0;
  }
  if (!next && index < list.length) next = { q: searchId, c: index, id: list[index].chapter.id, s: 0 };
  return { matches, total, next, stoppedBecause: next ? stoppedBecause : null, chaptersScanned, bytesScanned };
}

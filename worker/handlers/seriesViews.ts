import type { ChapterMeta, SeriesBook, SeriesSearchPage, SeriesTimeline, SeriesTimelineScene } from "../../shared/types";
import { CHAPTER_COLS } from "../db";
import type { Env } from "../env";
import { HttpError, json, type Handler } from "../http";
import { asSearchCursor, encodeCursor, lineExcerpt, searchFingerprint, searchPage } from "../search";
import { matchQuoteAt, occurrenceAt } from "../../shared/searchQuote";
import { toEntry } from "./bible";
import { requireSeries } from "./series";

// Read-only views across a series' novels: a search of their saved chapter text and a timeline
// of their scene cards. Both follow the series' book order. Soft-deleted novels and deleted
// chapters are never included; archived novels only when asked for. Letters, notes, reader
// feedback, matter, attachments and AI drafts are never read.

const MAX_QUERY = 200;

/** The novels a series view covers, in book order, and how many archived ones it left out. */
export async function seriesBooks(env: Env, seriesId: string, withArchived: boolean) {
  const { results } = await env.DB.prepare(
    `SELECT p.id, p.title, p.archived_at FROM series_books b
       JOIN projects p ON p.id = b.project_id
      WHERE b.series_id = ? AND p.deleted_at IS NULL
      ORDER BY b.position`,
  ).bind(seriesId).all<{ id: string; title: string; archived_at: string | null }>();
  const all: SeriesBook[] = results.map((row, i) => ({ id: row.id, title: row.title, book: i + 1, archived: row.archived_at !== null }));
  const books = withArchived ? all : all.filter((b) => !b.archived);
  return { books, archivedLeftOut: all.length - books.length };
}

/** Live chapters of these novels: book order, then chapter order. */
export async function seriesChapters(env: Env, books: SeriesBook[]): Promise<ChapterMeta[]> {
  if (!books.length) return [];
  const { results } = await env.DB.prepare(
    `SELECT ${CHAPTER_COLS} FROM chapters
      WHERE project_id IN (${books.map(() => "?").join(", ")}) AND deleted_at IS NULL
      ORDER BY position`,
  ).bind(...books.map((b) => b.id)).all<ChapterMeta>();
  const order = new Map(books.map((b, i) => [b.id, i]));
  return results.sort((a, b) => order.get(a.project_id)! - order.get(b.project_id)! || a.position - b.position);
}

const flag = (params: URLSearchParams, name: string) => params.get(name) === "1";

/**
 * GET /api/series/:id/search?q=&case=1&archived=1&cursor= — one page of literal matches in
 * the saved chapter text of the series' novels, using the connector's search_book engine.
 */
export const searchSeries: Handler = async (req, env, p) => {
  await requireSeries(env, p.id);
  const params = new URL(req.url).searchParams;
  const query = (params.get("q") ?? "").trim();
  if (!query) throw new HttpError(400, "Enter a word or phrase to search.");
  if (query.length > MAX_QUERY) throw new HttpError(400, `Search for ${MAX_QUERY} characters or fewer.`);
  const matchCase = flag(params, "case");
  const withArchived = flag(params, "archived");
  const searchId = searchFingerprint(p.id, withArchived, matchCase, query);
  const cursorText = params.get("cursor");
  const from = cursorText ? asSearchCursor(cursorText) : null;
  if (cursorText && (!from || from.q !== searchId)) {
    throw new HttpError(400, "That page belongs to a different search. Search again.");
  }

  const { books, archivedLeftOut } = await seriesBooks(env, p.id, withArchived);
  const chapters = await seriesChapters(env, books);
  const numbers = new Map<string, number>();
  const list = chapters.map((chapter) => {
    const number = (numbers.get(chapter.project_id) ?? 0) + 1;
    numbers.set(chapter.project_id, number);
    return { chapter, number };
  });
  const page = await searchPage(env, list, {
    searchId, query, matchCase, start: from?.c ?? 0, from,
    stale: {
      reordered: "Chapters or novels in this series changed since the search began. Search again to see the rest.",
      resaved: (title) => `“${title}” was saved again since the search began. Search again to see the rest.`,
    },
  });
  const result: SeriesSearchPage = {
    books,
    archived_left_out: archivedLeftOut,
    chapters: list.length,
    searched: page.next ? page.next.c : list.length,
    matches: page.matches.map((m) => {
      const { quote, start } = matchQuoteAt(m.lineText, m.column, m.length);
      return {
        project_id: m.chapter.project_id,
        chapter_id: m.chapter.id,
        chapter_title: m.chapter.title,
        chapter: m.number,
        line: m.line,
        excerpt: lineExcerpt(m, 60, 90),
        quote,
        occurrence: occurrenceAt(m.text, quote, m.offset + start),
      };
    }),
    next_cursor: page.next ? encodeCursor(page.next) : null,
  };
  return json(result);
};

/**
 * GET /api/series/:id/timeline?archived=1 — every scene card of the series' novels with its
 * story time as typed, plus the chapters and book order the series timeline sorts them by.
 * Reading story times is left to the browser, which shares the novel timeline's parser.
 */
export const seriesTimeline: Handler = async (req, env, p) => {
  await requireSeries(env, p.id);
  return json(await seriesTimelineData(env, p.id, flag(new URL(req.url).searchParams, "archived")));
};

/** The cards, chapters and book order a series timeline is arranged from. The connector uses it too. */
export async function seriesTimelineData(env: Env, seriesId: string, withArchived: boolean): Promise<SeriesTimeline> {
  const { books, archivedLeftOut } = await seriesBooks(env, seriesId, withArchived);
  const chapters = await seriesChapters(env, books);
  let scenes: SeriesTimelineScene[] = [];
  let ownNames: SeriesTimeline["own_names"] = [];
  if (books.length) {
    // As in the novel's scene list: a card in a deleted chapter is hidden with it.
    const { results } = await env.DB.prepare(
      `SELECT id, project_id, chapter_id, title, summary, pov, location, characters, position, story_time, story_minutes
         FROM scenes
        WHERE project_id IN (${books.map(() => "?").join(", ")})
          AND (chapter_id IS NULL OR chapter_id IN (SELECT id FROM chapters WHERE deleted_at IS NULL))
        ORDER BY position, created_at`,
    ).bind(...books.map((b) => b.id)).all<SeriesTimelineScene>();
    scenes = results;
    const own = await env.DB.prepare(
      `SELECT project_id, name, aliases FROM bible_entries
        WHERE project_id IN (${books.map(() => "?").join(", ")}) AND deleted_at IS NULL`,
    ).bind(...books.map((b) => b.id)).all<{ project_id: string; name: string; aliases: string }>();
    ownNames = own.results.map(toEntry).flatMap(({ project_id, name, aliases }) => [name, ...aliases].map((n) => ({ project_id, name: n })));
  }
  return {
    books,
    archived_left_out: archivedLeftOut,
    chapters: chapters.map(({ id, project_id, title, position }) => ({ id, project_id, title, position })),
    scenes,
    own_names: ownNames,
  };
}

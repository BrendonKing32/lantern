// Read-only connector tools across a series: search_series, get_series_timeline and
// list_series_mentions. They cover the
// same novels, chapters and cards as the app's Search series and Timeline pages, with the same
// search engine (worker/search.ts) and the same timeline arranging (shared/seriesTimeline.ts).
// Spec: docs/design/connector-series.md; list_series_mentions is docs/design/connector-gaps.md §7.3.
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { arrangeSeriesTimeline, type SeriesEvent } from "../../shared/seriesTimeline";
import type { SeriesBook, SeriesEntryMentions } from "../../shared/types";
import { requireProject } from "../db";
import type { Env } from "../env";
import { requireSeriesEntry } from "../handlers/seriesGuide";
import { seriesEntryMentions } from "../handlers/seriesMentions";
import { seriesBooks, seriesChapters, seriesTimelineData } from "../handlers/seriesViews";
import { HttpError } from "../http";
import {
  asSearchCursor, encodeCursor, lineExcerpt, searchFingerprint, searchPage, SEARCH_CHAPTER_LIMIT, SEARCH_LIMIT,
} from "../search";
import { readViaApp } from "./appRead";
import { DATA_OUTPUT_SCHEMA, dataResult, registerConnectorTool } from "./telemetry";

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, openWorldHint: false } as const;

export const TIMELINE_RULE =
  "Calendar dates mean the same in every novel, so dated cards from all the novels share one list in story order. " +
  "Day numbers count from each novel's own Day 1, so each novel's day-numbered cards are a separate list and are " +
  "never compared across novels. Cards with no story time, or one Lantern can't read, are listed apart. Ties, and " +
  "cards without a time, follow series book order, then chapter order, then the card's place in its chapter.";

const seriesArgs = {
  series_id: z.string().max(200).optional().describe("A series id, from list_novels' series.id"),
  novel_id: z.string().max(200).optional().describe("Instead of series_id: any novel in the series, from list_novels"),
  include_archived: z.boolean().optional().describe("Include the series' archived novels (default false)"),
};

/** The series named directly, or the one a novel is in now. */
async function resolveSeries(env: Env, seriesId: string | undefined, novelId: string | undefined) {
  if ((seriesId === undefined) === (novelId === undefined)) {
    throw new HttpError(400, "Give either series_id or novel_id, not both and not neither.");
  }
  if (novelId !== undefined) {
    const novel = await requireProject(env, novelId);
    const row = await env.DB.prepare(
      "SELECT s.id, s.title FROM series_books b JOIN series s ON s.id = b.series_id WHERE b.project_id = ?",
    ).bind(novelId).first<{ id: string; title: string }>();
    if (!row) {
      throw new HttpError(400, `“${novel.title}” isn't in a series. Use search_book to search it, or get_outline ` +
        "for its scene cards' story times.");
    }
    return row;
  }
  const row = await env.DB.prepare("SELECT id, title FROM series WHERE id = ?").bind(seriesId)
    .first<{ id: string; title: string }>();
  if (!row) throw new HttpError(404, "That series wasn't found. Call list_novels: each novel lists its series id.");
  return row;
}

const novelOf = (b: SeriesBook) => ({ novel_id: b.id, title: b.title, book: b.book, archived: b.archived });

function event(e: SeriesEvent) {
  return {
    scene_id: e.scene.id,
    title: e.scene.title,
    summary: e.scene.summary,
    pov: e.scene.pov,
    location: e.scene.location,
    novel_id: e.book.id,
    novel_title: e.book.title,
    book: e.book.book,
    chapter: e.chapter,
    scene: e.sceneNumber,
    story_time: e.scene.story_time,
    read_as: e.normalized,
  };
}

export function registerSeriesTools(server: McpServer, env: Env) {
  registerConnectorTool(
    server,
    "search_series",
    {
      title: "Search a series",
      description:
        "Find a literal word or phrase in the saved chapter text of every novel in a series, in book order and then " +
        `reading order (up to ${SEARCH_LIMIT} matches and ${SEARCH_CHAPTER_LIMIT} chapters per call). Give series_id, ` +
        "or novel_id for the series that novel is in. Each match names its novel, book number and chapter (numbered " +
        "within its own novel). Archived novels are left out unless include_archived is true; archived_left_out says " +
        "how many. Only saved chapter text is searched, never notes, letters, drafts, History or deleted chapters. " +
        "When next_cursor is returned, call again with the same arguments and that cursor; nothing is skipped or " +
        "repeated. complete is true only when the search reached the end of the series. total counts the matches " +
        "from where this call started to the end of the last chapter it scanned.",
      inputSchema: {
        ...seriesArgs,
        query: z.string().min(1).max(200),
        match_case: z.boolean().optional(),
        cursor: z.string().max(1000).optional().describe("next_cursor from the previous call of this search"),
      },
      outputSchema: DATA_OUTPUT_SCHEMA,
      annotations: READ_ONLY,
    },
    async ({ series_id, novel_id, include_archived = false, query, match_case = false, cursor }) => {
      const series = await resolveSeries(env, series_id, novel_id);
      // The same fingerprint as the app's series search, so a cursor only continues the search it came from.
      const searchId = searchFingerprint(series.id, include_archived, match_case, query);
      const from = cursor ? asSearchCursor(cursor) : null;
      if (cursor && !from) {
        throw new HttpError(400, "That cursor isn't one search_series gave. Start the search again without a cursor.");
      }
      if (from && from.q !== searchId) {
        throw new HttpError(400, "That cursor belongs to a different search. Use the same series, query, match_case " +
          "and include_archived as the call that returned it, or start again without a cursor.");
      }
      const { books, archivedLeftOut } = await seriesBooks(env, series.id, include_archived);
      const byId = new Map(books.map((b) => [b.id, b]));
      const counts = new Map<string, number>();
      const list = (await seriesChapters(env, books)).map((chapter) => {
        const number = (counts.get(chapter.project_id) ?? 0) + 1;
        counts.set(chapter.project_id, number);
        return { chapter, number };
      });
      const start = from?.c ?? 0;
      const page = await searchPage(env, list, {
        searchId, query, matchCase: match_case, start, from,
        stale: {
          reordered: "Chapters or novels in this series were added, removed or reordered since this search began, " +
            "so the cursor no longer points to the same place. Start the search again without a cursor.",
          resaved: (title) => `“${title}” was saved again since this search began, so the matches left in it may ` +
            "have moved. Start the search again without a cursor.",
        },
      });
      return dataResult({
        series: { id: series.id, title: series.title },
        novels: books.map(novelOf),
        archived_left_out: archivedLeftOut,
        matches: page.matches.map((m) => {
          const book = byId.get(m.chapter.project_id)!;
          return {
            novel_id: book.id,
            novel_title: book.title,
            book: book.book,
            chapter_id: m.chapter.id,
            chapter: m.number,
            chapter_title: m.chapter.title,
            line: m.line,
            text: lineExcerpt(m, 120, 120),
          };
        }),
        total: page.total,
        complete: page.next === null,
        stopped_because: page.stoppedBecause,
        chapters: list.length,
        chapters_searched: page.next ? page.next.c : list.length,
        chapters_scanned: page.chaptersScanned,
        bytes_scanned: page.bytesScanned,
        next_cursor: page.next ? encodeCursor(page.next) : null,
      });
    },
  );

  registerConnectorTool(
    server,
    "get_series_timeline",
    {
      title: "Get a series timeline",
      description:
        "The scene cards of every novel in a series, arranged by story time. Give series_id, or novel_id for the " +
        "series that novel is in. calendar holds cards with a calendar date from all the novels, in story order. " +
        "day_numbers holds one list per novel for cards with a day number (\"Day 3\"): day numbers count from each " +
        "novel's own Day 1, so never compare them between novels. no_story_time holds cards with no story time, or one " +
        "Lantern can't read. Ties go by book, then chapter, then the card's place in its chapter. Each card keeps " +
        "story_time exactly as the author wrote it, beside read_as, Lantern's reading of it. Archived novels are left " +
        "out unless include_archived is true; cards in deleted chapters are hidden.",
      inputSchema: seriesArgs,
      outputSchema: DATA_OUTPUT_SCHEMA,
      annotations: READ_ONLY,
    },
    async ({ series_id, novel_id, include_archived = false }) => {
      const series = await resolveSeries(env, series_id, novel_id);
      const timeline = await seriesTimelineData(env, series.id, include_archived);
      const { dated, days, unknown } = arrangeSeriesTimeline(timeline);
      return dataResult({
        series: { id: series.id, title: series.title },
        novels: timeline.books.map(novelOf),
        archived_left_out: timeline.archived_left_out,
        rule: TIMELINE_RULE,
        calendar: dated.map(event),
        day_numbers: days.map((group) => ({
          novel_id: group.book.id,
          novel_title: group.book.title,
          book: group.book.book,
          events: group.events.map(event),
        })),
        no_story_time: unknown.map(event),
      });
    },
  );
  registerConnectorTool(
    server,
    "list_series_mentions",
    {
      title: "List where a series entry is mentioned",
      description:
        "For a series Story Guide entry (an id from get_story_guide with source \"series\"), the chapters across " +
        "the series' novels whose saved text links to it or names it, in book order and then reading order, as its " +
        `Mentioned in list shows in Lantern. Up to ${SEARCH_LIMIT} chapters with mentions per call; each gives its ` +
        "novel, book number, chapter (numbered within its own novel), how many [[links]] reach the entry and how " +
        "many times a name appears unlinked. In a novel whose own Story Guide entry takes one of the names, that " +
        "name reaches the novel's entry there, so it isn't counted; hidden says which names and where. Archived " +
        "novels are left out unless include_archived is true; archived_left_out says how many. When next_cursor is " +
        "returned, call again with the same arguments and that cursor; nothing is skipped or repeated.",
      inputSchema: {
        entry_id: z.string().max(200).describe("A series entry id, from get_story_guide"),
        include_archived: z.boolean().optional().describe("Include the series' archived novels (default false)"),
        cursor: z.string().max(1000).optional().describe("next_cursor from the previous call for this entry"),
      },
      outputSchema: DATA_OUTPUT_SCHEMA,
      annotations: READ_ONLY,
    },
    async ({ entry_id, include_archived = false, cursor }) => {
      const entry = await requireSeriesEntry(env, entry_id);
      // The app's own route, so the limits, counting and cursor are the ones Mentioned in uses.
      const page = await readViaApp<SeriesEntryMentions>(seriesEntryMentions, { id: entry.id }, env, {
        archived: include_archived ? "1" : undefined,
        cursor,
      });
      const series = await env.DB.prepare("SELECT id, title FROM series WHERE id = ?").bind(entry.series_id)
        .first<{ id: string; title: string }>();
      const byId = new Map(page.books.map((b) => [b.id, b]));
      const titleOf = (id: string) => byId.get(id)?.title ?? "";
      return dataResult({
        entry: { id: entry.id, name: entry.name, aliases: entry.aliases, kind: entry.kind },
        series: series ? { id: series.id, title: series.title } : { id: entry.series_id, title: "" },
        novels: page.books.map(novelOf),
        archived_left_out: page.archived_left_out,
        hidden: page.hidden.map((h) => ({
          novel_id: h.project_id,
          novel_title: titleOf(h.project_id),
          names: h.names.map((n) => ({ name: n.name, taken_by_novel_entry: n.by })),
        })),
        mentions: page.mentions.map((m) => ({
          novel_id: m.project_id,
          novel_title: titleOf(m.project_id),
          book: byId.get(m.project_id)?.book ?? null,
          chapter_id: m.chapter_id,
          chapter: m.chapter,
          chapter_title: m.chapter_title,
          links: m.links,
          plain: m.plain,
        })),
        complete: page.next_cursor === null,
        chapters: page.chapters,
        chapters_searched: page.searched,
        next_cursor: page.next_cursor,
      });
    },
  );
}

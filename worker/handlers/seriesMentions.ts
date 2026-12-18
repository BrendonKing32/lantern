import type { HiddenName, SeriesEntryMention, SeriesEntryMentions } from "../../shared/types";
import { mentionCounter, type MentionCount } from "../../shared/mentions";
import { entryIndex, linkKey } from "../../shared/wikilinks";
import { HttpError, json, type Handler } from "../http";
import { asSearchCursor, encodeCursor, readChapterPage, SEARCH_LIMIT, searchFingerprint } from "../search";
import { toEntry } from "./bible";
import { requireSeriesEntry } from "./seriesGuide";
import { seriesBooks, seriesChapters } from "./seriesViews";

// A series entry's **Mentioned in**: the chapters across the series' novels that link to it or
// name it, counted the way a novel entry's list counts (shared/mentions.ts). The Worker reads the
// saved chapter text a page at a time with the search engine's reading loop, covering the same
// novels and chapters as series search. Only chapter text and the two guides' names are read:
// never notes, letters, reader feedback, matter, attachments, AI drafts or History.
//
// A novel's own entry hides a series entry's name there, since [[that name]] reaches the novel's
// entry. So in each novel only the names still the series entry's own are counted, and the
// response says which names were left out where.

/**
 * GET /api/series-entries/:id/mentions?archived=1&cursor= — one page of the chapters that
 * mention a series entry, in book and reading order.
 */
export const seriesEntryMentions: Handler = async (req, env, p) => {
  const entry = await requireSeriesEntry(env, p.id);
  const params = new URL(req.url).searchParams;
  const withArchived = params.get("archived") === "1";
  const names = [entry.name, ...entry.aliases];
  const listId = searchFingerprint("mentions", entry.series_id, entry.id, withArchived, ...names);
  const cursorText = params.get("cursor");
  const from = cursorText ? asSearchCursor(cursorText) : null;
  if (cursorText && (!from || from.q !== listId)) {
    throw new HttpError(400, "That page belongs to a different search. Search again.");
  }

  const { books, archivedLeftOut } = await seriesBooks(env, entry.series_id, withArchived);

  // Per novel, the names its own live entries take for themselves.
  const local = new Map<string, { name: string; aliases: string[] }[]>();
  if (books.length) {
    const { results } = await env.DB.prepare(
      `SELECT project_id, name, aliases FROM bible_entries
        WHERE project_id IN (${books.map(() => "?").join(", ")}) AND deleted_at IS NULL`,
    ).bind(...books.map((b) => b.id)).all<{ project_id: string; name: string; aliases: string }>();
    for (const row of results) {
      const list = local.get(row.project_id) ?? [];
      list.push(toEntry(row));
      local.set(row.project_id, list);
    }
  }
  const hidden: SeriesEntryMentions["hidden"] = [];
  const counters = new Map<string, (text: string) => MentionCount>();
  for (const book of books) {
    const index = entryIndex(local.get(book.id) ?? []);
    const taken: HiddenName[] = [];
    const own: string[] = [];
    for (const name of names) {
      const by = index.get(linkKey(name));
      if (by) taken.push({ name, by: by.name });
      else own.push(name);
    }
    if (taken.length) hidden.push({ project_id: book.id, names: taken });
    // A novel where every name is hidden has nothing of this entry's to count: its chapters aren't read.
    if (own.length) counters.set(book.id, mentionCounter(own));
  }

  // Only whole novels are left out, so chapter numbers are as in series search.
  const chapters = (await seriesChapters(env, books)).filter((c) => counters.has(c.project_id));
  const numbers = new Map<string, number>();
  const list = chapters.map((chapter) => {
    const number = (numbers.get(chapter.project_id) ?? 0) + 1;
    numbers.set(chapter.project_id, number);
    return { chapter, number };
  });

  const mentions: SeriesEntryMention[] = [];
  // A result is a whole chapter, so a page always ends between chapters and needs no text-version pin.
  const page = await readChapterPage(env, list, {
    start: from?.c ?? 0,
    startId: from?.id,
    reordered: "Chapters or novels in this series changed since the search began. Search again to see the rest.",
    full: () => mentions.length >= SEARCH_LIMIT,
    visit: ({ chapter, number, content }) => {
      const { links, plain } = counters.get(chapter.project_id)!(content);
      if (links || plain) {
        mentions.push({ project_id: chapter.project_id, chapter_id: chapter.id, chapter_title: chapter.title, chapter: number, links, plain });
      }
      return false;
    },
  });
  const next = page.index < list.length ? { q: listId, c: page.index, id: list[page.index].chapter.id, s: 0 } : null;
  const result: SeriesEntryMentions = {
    books,
    archived_left_out: archivedLeftOut,
    chapters: list.length,
    searched: next ? next.c : list.length,
    hidden,
    mentions,
    next_cursor: next ? encodeCursor(next) : null,
  };
  return json(result);
};

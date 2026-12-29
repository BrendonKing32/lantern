import type { ChapterMeta } from "../shared/types";
import { matchQuoteAt, occurrenceAt } from "../shared/searchQuote";
import { matchExcerpt, searchPattern, textMatches } from "../shared/textSearch";

export interface SearchMatch {
  chapterId: string;
  chapterTitle: string;
  excerpt: string;
  /** The matched characters, as written. */
  text: string;
  /** The match and the words around it on its line, exactly as written, for the editor to select. */
  quote: string;
  /** Which copy of `quote` in the chapter this is, from 0, when the same stretch repeats. */
  occurrence: number;
  index: number;
}

export function replaceBookText(
  content: string,
  query: string,
  replacement: string,
  caseSensitive = false,
): { content: string; count: number } {
  if (!query) return { content, count: 0 };
  let count = 0;
  const replaced = content.replace(searchPattern(query, caseSensitive), () => {
    count++;
    return replacement;
  });
  return { content: replaced, count };
}

export function findBookMatches(
  chapters: ChapterMeta[],
  contents: Map<string, string>,
  query: string,
  caseSensitive = false,
  limit = 500,
): SearchMatch[] {
  if (!query) return [];
  const matches: SearchMatch[] = [];
  const pattern = searchPattern(query, caseSensitive);
  for (const chapter of chapters) {
    const content = contents.get(chapter.id) ?? "";
    for (const { index, end } of textMatches(content, pattern)) {
      if (matches.length >= limit) break;
      matches.push({
        chapterId: chapter.id,
        chapterTitle: chapter.title,
        excerpt: matchExcerpt(content, { index, end }),
        text: content.slice(index, end),
        ...quoteAt(content, index, end),
        index,
      });
    }
    if (matches.length >= limit) break;
  }
  return matches;
}

/**
 * The exact stretch around content[index, end) on its own line, as series search sends it, and
 * which copy of that stretch in the chapter it is.
 */
function quoteAt(content: string, index: number, end: number): { quote: string; occurrence: number } {
  const lineStart = content.lastIndexOf("\n", index - 1) + 1;
  const next = content.indexOf("\n", end);
  const lineEnd = next === -1 ? content.length : next;
  const { quote, start } = matchQuoteAt(content.slice(lineStart, lineEnd), index - lineStart, end - index);
  return { quote, occurrence: occurrenceAt(content, quote, lineStart + start) };
}

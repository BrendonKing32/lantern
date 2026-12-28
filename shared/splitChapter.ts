import { normalizeText, rawOffset, splitScenes, type Passage } from "./scenes";
import { countWords } from "./wordcount";

export interface ChapterSplit {
  first: string;
  second: string;
  /** Offsets in the text as given; what lies between them is in neither half. */
  firstEnd: number;
  secondStart: number;
  /** The whole chapter's passages before the split. */
  passages: Passage[];
  /** Passages from this index on are in the second half. A passage the cut runs through counts as the first half's. */
  secondFrom: number;
}

const isIndent = (character: string | undefined) => character === " " || character === "\t";

/** Step back over blank lines, to the end of the last line with writing on it. */
function beforeBlankLines(text: string, offset: number): number {
  for (;;) {
    let start = offset;
    while (isIndent(text[start - 1])) start--;
    if (text[start - 1] !== "\n") return offset;
    offset = start - 1;
  }
}

/** Step on over blank lines, to the start of the next line with writing on it. */
function afterBlankLines(text: string, offset: number): number {
  for (;;) {
    let end = offset;
    while (isIndent(text[end])) end++;
    if (text[end] !== "\n") return offset;
    offset = end + 1;
  }
}

/** Keep a line's own indent and trailing spaces with it when the cut is among them. */
function clearOfEdgeSpaces(text: string, at: number): number {
  let start = at;
  while (isIndent(text[start - 1])) start--;
  if (start === 0 || text[start - 1] === "\n") return start;
  let end = at;
  while (isIndent(text[end])) end++;
  return end === text.length || text[end] === "\n" ? end : at;
}

/**
 * Cut a chapter's text in two at `at`, an offset into the text as given. The blank lines on either
 * side of the cut are left out, and so is a scene break if the cut is at one; every other character,
 * line endings included, is kept. Null when `at` isn't a place in the text, or either half would
 * have no words.
 */
export function splitChapterText(text: string, at: number, chapterTitle?: string): ChapterSplit | null {
  if (!Number.isSafeInteger(at) || at < 0 || at > text.length) return null;
  // Never cut a character stored as two halves, such as an emoji.
  if (/[\uD800-\uDBFF]/.test(text[at - 1] ?? "") && /[\uDC00-\uDFFF]/.test(text[at] ?? "")) return null;
  const normalized = normalizeText(text);
  const cut = clearOfEdgeSpaces(normalized, normalizeText(text.slice(0, at)).length);
  const passages = splitScenes(text, chapterTitle);
  let from = beforeBlankLines(normalized, cut);
  let to = afterBlankLines(normalized, cut);
  let secondFrom = passages.filter((passage) => passage.start <= cut).length;
  for (const passage of passages) {
    if (passage.breakStart === null) continue;
    const breakFrom = beforeBlankLines(normalized, passage.breakStart);
    const breakTo = afterBlankLines(normalized, passage.start);
    if (cut < breakFrom || cut > breakTo) continue;
    from = breakFrom;
    to = breakTo;
    secondFrom = passage.index;
    break;
  }
  const firstEnd = rawOffset(text, from);
  const secondStart = rawOffset(text, to);
  const first = text.slice(0, firstEnd);
  const second = text.slice(secondStart);
  return countWords(first) && countWords(second)
    ? { first, second, firstEnd, secondStart, passages, secondFrom }
    : null;
}

import { makeAnchor, type TextAnchor } from "../../shared/anchors";

/**
 * Word comments travel through the preview as invisible markers in the chapter text: a start and
 * an end character per comment, from Unicode's supplementary private use area, which no font draws
 * and no manuscript uses. Merging, splitting and moving chapters carry them along with the words,
 * so a comment's passage is known in the chapter's final text. The markers are stripped before
 * anything is saved.
 */
const START = 0xf0000;
const END = 0xf8000;
export const MAX_COMMENTS = 0x8000;

export const startMarker = (id: number) => String.fromCodePoint(START + id);
export const endMarker = (id: number) => String.fromCodePoint(END + id);

/** Any comment marker. */
export const MARKER = /[\u{F0000}-\u{FFFFF}]/gu;
/** A character class matching markers, for regexes built with the `u` flag. */
export const MARKER_CLASS = "\\u{F0000}-\\u{FFFFF}";

export interface ImportComment {
  id: number;
  author: string;
  /** The comment, with replies joined as "Author: reply" lines. */
  text: string;
}

export function stripMarkers(text: string): string {
  return text.replace(MARKER, "");
}

/** Where each comment's passage is in a chapter, as offsets in the text without markers. */
export function commentRanges(text: string): { clean: string; ranges: Map<number, { from: number; to: number }> } {
  const ranges = new Map<number, { from: number; to: number }>();
  const starts = new Map<number, number>();
  let clean = "";
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (code >= START && code < END) starts.set(code - START, clean.length);
    else if (code >= END && code < END + MAX_COMMENTS) {
      const id = code - END;
      const from = starts.get(id);
      if (from !== undefined) ranges.set(id, { from, to: clean.length });
    } else clean += ch;
  }
  // A comment whose end went to another chapter (after a split) covers the rest of its paragraph.
  for (const [id, from] of starts) {
    if (ranges.has(id)) continue;
    const end = clean.indexOf("\n\n", from);
    ranges.set(id, { from, to: end === -1 ? clean.length : end });
  }
  return { clean, ranges };
}

/** A note anchor for a range, trimmed of surrounding whitespace and capped at 2,000 characters. */
export function anchorFor(text: string, from: number, to: number): TextAnchor | null {
  while (from < to && /\s/.test(text[from])) from++;
  while (to > from && /\s/.test(text[to - 1])) to--;
  if (to <= from) return null;
  return makeAnchor(text, from, Math.min(to, from + 2000));
}

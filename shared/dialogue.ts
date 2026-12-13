// Finds the dialogue in chapter text, so the grammar checker can go easier on
// what characters say than on narration.
//
// Each line is a paragraph. A quote left open at the end of a paragraph ends
// there, which suits the convention of opening, but not closing, each paragraph
// of a long speech.

import { countWords } from "./wordcount";

export interface TextRange {
  from: number;
  to: number;
}

const OPENS_AFTER = /[\s([{—–“"‘']/u;

/** A single quote opens speech at the start of a paragraph or after a space or dash, before a non-space. */
function opensSingle(line: string, i: number): boolean {
  const before = i === 0 ? " " : line[i - 1];
  const after = line[i + 1];
  return OPENS_AFTER.test(before) && after !== undefined && !/\s/.test(after);
}

/**
 * The closing single quote after `from`: one that follows a non-space and
 * isn't followed by a letter, so the apostrophes in “don’t” and “’em” aren't taken for it.
 */
function closingSingle(line: string, from: number, mark: string): number {
  for (let j = from; j < line.length; j++) {
    if (line[j] !== mark) continue;
    if (/\s/.test(line[j - 1] ?? " ")) continue;
    if (/\p{L}/u.test(line[j + 1] ?? "")) continue;
    return j;
  }
  return -1;
}

function scanLine(line: string, offset: number, out: TextRange[]) {
  let i = 0;
  while (i < line.length) {
    const c = line[i];
    let end = -1;
    if (c === "“") {
      const j = line.indexOf("”", i + 1);
      end = j < 0 ? line.length : j + 1;
    } else if (c === '"') {
      const j = line.indexOf('"', i + 1);
      end = j < 0 ? line.length : j + 1;
    } else if (c === "‘" && opensSingle(line, i)) {
      const j = closingSingle(line, i + 1, "’");
      end = j < 0 ? line.length : j + 1;
    } else if (c === "'" && opensSingle(line, i)) {
      // Straight single quotes are apostrophes too often to trust an unclosed one.
      const j = closingSingle(line, i + 1, "'");
      if (j >= 0) end = j + 1;
    }
    if (end > i) {
      out.push({ from: offset + i, to: offset + end });
      i = end;
    } else {
      i++;
    }
  }
}

/** The spans of quoted speech in `text`, quotation marks included, in order. */
export function dialogueRanges(text: string): TextRange[] {
  const out: TextRange[] = [];
  let offset = 0;
  for (const line of text.split("\n")) {
    scanLine(line, offset, out);
    offset += line.length + 1;
  }
  return out;
}

/** Whether `from`–`to` lies wholly inside one of `ranges` (sorted, as dialogueRanges gives them). */
export function inRanges(ranges: TextRange[], from: number, to: number): boolean {
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const r = ranges[mid];
    if (r.to <= from) lo = mid + 1;
    else if (r.from > from) hi = mid - 1;
    else return to <= r.to;
  }
  return false;
}

/** Words inside quoted speech in `text`, counted with countWords. Quotation marks add no words. */
export function dialogueWords(text: string): number {
  return dialogueRanges(text).reduce((n, r) => n + countWords(text.slice(r.from, r.to)), 0);
}

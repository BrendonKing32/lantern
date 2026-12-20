// The stretch of text a search result hands the editor to select: the match and the words
// around it on its own line. Novel Search and series search both build it here, so a result
// lands on the same passage whichever search found it.

/** Characters kept on each side of the match. */
export const QUOTE_AROUND = 40;

/**
 * Up to 40 characters each side of a match, never past its line, with both ends trimmed.
 * `column` is where the match starts on `line` and `length` how long it is. A `…` at either
 * end of the stretch is dropped, as series search always did, so the stretch is plain text.
 */
export function matchQuote(line: string, column: number, length: number): string {
  return matchQuoteAt(line, column, length).quote;
}

/** The same stretch as `matchQuote`, with where it starts on `line` once trimmed. */
export function matchQuoteAt(line: string, column: number, length: number): { quote: string; start: number } {
  const from = Math.max(0, column - QUOTE_AROUND);
  const to = Math.min(line.length, column + length + QUOTE_AROUND);
  // As series search always built it: mark the cut ends with …, drop one … from each end, trim.
  // With no cut, that drops a … the writer typed at the line's edge; kept so quotes don't change.
  let body = line.slice(from, to);
  let start = from;
  if (from === 0 && body.startsWith("…")) { body = body.slice(1); start++; }
  if (to === line.length && body.endsWith("…")) body = body.slice(0, -1);
  const quote = body.trim();
  return { quote, start: start + (body.length - body.trimStart().length) };
}

// Copies of a quote may overlap ("ha ha" twice in "ha ha ha"), so each search for the next copy
// starts one character after the last one found. Counting and finding step the same way, so a
// count made by a search is the copy the editor selects.

/** How many copies of `quote` start before `position` in `text`. */
export function occurrenceAt(text: string, quote: string, position: number): number {
  if (!quote) return 0;
  let count = 0;
  for (let at = text.indexOf(quote); at !== -1 && at < position; at = text.indexOf(quote, at + 1)) count++;
  return count;
}

/** Where the copy of `quote` numbered `n` (from 0) starts in `text`, or -1 if there are fewer. */
export function nthIndexOf(text: string, quote: string, n: number): number {
  if (!quote || n < 0 || !Number.isInteger(n)) return -1;
  let at = text.indexOf(quote);
  for (let i = 0; i < n && at !== -1; i++) at = text.indexOf(quote, at + 1);
  return at;
}

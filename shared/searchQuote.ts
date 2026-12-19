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
  const start = Math.max(0, column - QUOTE_AROUND);
  const end = Math.min(line.length, column + length + QUOTE_AROUND);
  const marked = `${start > 0 ? "…" : ""}${line.slice(start, end)}${end < line.length ? "…" : ""}`;
  return marked.replace(/^…|…$/g, "").trim();
}

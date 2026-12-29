// Literal text matching and result excerpts, shared by the app's search of chapters and the
// Worker's search of the planning (docs/design/search-everything.md), so the two can't drift apart.

/** Matches the words of `query` literally, ignoring case (beyond A to Z too) unless told not to. */
export function searchPattern(query: string, caseSensitive = false): RegExp {
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(escaped, caseSensitive ? "gu" : "giu");
}

/** Where a match starts, and the character after its last one. */
export interface TextMatch { index: number; end: number }

/** Each match in `content`, in order. `pattern` comes from `searchPattern`, for a query that isn't empty. */
export function* textMatches(content: string, pattern: RegExp): Generator<TextMatch> {
  // Read from its own position, so stopping early or searching another text can't disturb this one.
  let from = 0;
  for (;;) {
    pattern.lastIndex = from;
    const match = pattern.exec(content);
    if (!match) return;
    from = match.index + match[0].length;
    yield { index: match.index, end: from };
  }
}

/** A match with some of the text around it on one line, marked with … where the text goes on. */
export function matchExcerpt(content: string, { index, end }: TextMatch): string {
  const left = Math.max(0, index - 55);
  const right = Math.min(content.length, end + 75);
  return `${left ? "…" : ""}${content.slice(left, right).replace(/\s+/g, " ")}${right < content.length ? "…" : ""}`;
}

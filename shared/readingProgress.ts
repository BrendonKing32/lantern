/** A reader has finished a chapter once they've had 95% of its text on screen. */
export const FINISHED_FRACTION = 0.95;

/** How far through a chapter an offset is, as a whole percentage from 0 to 100. */
export function percentThrough(offset: number, length: number): number {
  if (length <= 0) return 0;
  return Math.round(Math.min(100, Math.max(0, (offset / length) * 100)));
}

export function isFinished(furthest: number, length: number): boolean {
  return length > 0 && furthest >= length * FINISHED_FRACTION;
}

/** The first 80 characters of the paragraph (line) holding `offset`, skipping blank lines. */
export function stopExcerpt(text: string, offset: number): string {
  const at = Math.max(0, Math.min(offset, text.length));
  let start = text.lastIndexOf("\n", at - 1) + 1;
  let end = text.indexOf("\n", at);
  if (end === -1) end = text.length;
  let paragraph = text.slice(start, end);
  // A stop on a blank line belongs to the next paragraph with words, or failing that the last one.
  if (!paragraph.trim()) {
    const after = text.slice(end).match(/\S[^\n]*/);
    if (after) paragraph = after[0];
    else {
      const before = text.slice(0, start).trimEnd();
      start = before.lastIndexOf("\n") + 1;
      paragraph = before.slice(start);
    }
  }
  return paragraph.trim().slice(0, 80);
}

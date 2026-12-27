// Shared by the Worker and the editor so counts always agree.
export function countWords(markdown: string): number {
  const text = markdown
    .replace(/```[\s\S]*?```/g, " ") // fenced code
    .replace(/<\/?u>/g, "") // underline marks
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ") // images
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1") // links → their text
    .replace(/[#>*_`~|]/g, " "); // markdown marks
  const words = text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu);
  return words ? words.length : 0;
}

/** The most words, either way, that one save can report as moved rather than written. */
export const MAX_MOVED_WORDS = 50_000;

/** The part of `moved` one save can carry. What is left over goes with the next save. */
export function movedWordsToSend(moved: number): number {
  return Math.max(-MAX_MOVED_WORDS, Math.min(MAX_MOVED_WORDS, moved));
}

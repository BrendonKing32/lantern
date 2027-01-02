// Which of two spellings the writer keeps in a novel. Shared by the page and the Worker so both
// accept the same values.

/** One choice. `keep` is null when both are right. */
export interface SpellingChoice {
  /** The two spellings, lowercased and in order, with a line break between. */
  pair: string;
  keep: string | null;
}

/** Most choices one novel keeps. */
export const MAX_SPELLING_CHOICES = 2_000;

const MAX_PAIR_LENGTH = 200;
/** A word, or two with a space between, as "good bye" is. */
const SPELLING = /^[\p{L}\p{N}][\p{L}\p{M}\p{N}'-]*(?: [\p{L}\p{N}][\p{L}\p{M}\p{N}'-]*)?$/u;

/** The key two spellings are kept under, whichever comes first. */
export const spellingPair = (a: string, b: string): string => (a < b ? `${a}\n${b}` : `${b}\n${a}`);

export function isSpellingPair(value: unknown): value is string {
  if (typeof value !== "string" || value.length > MAX_PAIR_LENGTH) return false;
  const [a, b, ...more] = value.split("\n");
  return b !== undefined && more.length === 0 && a < b && SPELLING.test(a) && SPELLING.test(b) && value === value.toLowerCase();
}

/** Whether `keep` can be chosen for a pair: one of its two spellings, or null for both. */
export const canKeep = (pair: string, keep: unknown): keep is string | null =>
  keep === null || (typeof keep === "string" && pair.split("\n").includes(keep));

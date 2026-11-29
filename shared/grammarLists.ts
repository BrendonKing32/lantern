// A novel's grammar-check exceptions: words added to its dictionary and
// problems marked as ignored. Shared by the page and the Worker so both accept
// the same values.

export interface GrammarLists {
  /** Words that aren't misspellings in this novel. */
  words: string[];
  /** Harper context hashes of ignored problems, as decimal text (they're 64-bit). */
  ignored: string[];
}

/** Most entries accepted in one request. */
export const MAX_GRAMMAR_BATCH = 500;
/** Most entries of each kind one novel keeps. */
export const MAX_GRAMMAR_ENTRIES = 20_000;

const MAX_WORD_LENGTH = 64;
const U64_MAX = (1n << 64n) - 1n;

/** A word that can go in the dictionary: letters, apostrophes and hyphens. */
export function isDictionaryWord(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_WORD_LENGTH && /^[\p{L}'’-]+$/u.test(value);
}

/** A Harper context hash written as a plain unsigned 64-bit decimal number. */
export function isIgnoredHash(value: unknown): value is string {
  if (typeof value !== "string" || !/^(0|[1-9]\d{0,19})$/.test(value)) return false;
  return BigInt(value) <= U64_MAX;
}

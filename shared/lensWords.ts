// The words and phrases the My words lens marks, in every novel. Shared by the page and the Worker so
// both keep the same spelling of an entry and refuse the same ones.

/** The most words in one entry. */
export const MAX_ENTRY_WORDS = 5;
/** The most entries on the list. */
export const MAX_LENS_WORDS = 200;
const MAX_WORD_LENGTH = 64;

/** What's wrong with an entry lensWord refuses. */
export const NOT_A_LENS_WORD = `Use up to ${MAX_ENTRY_WORDS} words, made of letters, numbers, apostrophes and hyphens.`;

/** An entry as the list keeps it: lowercase, with straight apostrophes and single spaces. Null if it can't be one. */
export function lensWord(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const words = value.normalize("NFC").toLowerCase().replace(/[‘’]/g, "'").split(/\s+/).filter(Boolean);
  const fits = words.every((w) => w.length <= MAX_WORD_LENGTH && /^[\p{L}\p{N}'-]+$/u.test(w) && /[\p{L}\p{N}]/u.test(w));
  return words.length > 0 && words.length <= MAX_ENTRY_WORDS && fits ? words.join(" ") : null;
}

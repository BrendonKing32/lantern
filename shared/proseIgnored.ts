// The words a novel's prose lenses leave alone, and the phrases Habits does. Shared by the page and the Worker so both accept
// the same values.

import { isDictionaryWord } from "./grammarLists";

/**
 * The lenses whose marks can be ignored. Rhythm marks sentences, so there's no word to ignore.
 * `phrases` isn't a lens: it's the list in Analytics → Book → Habits.
 */
export const IGNORING_LENSES = ["filter", "echoes", "adverbs", "dialogue", "phrases"] as const;
export type IgnoringLens = (typeof IGNORING_LENSES)[number];

/** Lowercased words (or phrases), in order, for each lens. */
export type ProseIgnored = Record<IgnoringLens, string[]>;

export const isIgnoringLens = (value: unknown): value is IgnoringLens =>
  (IGNORING_LENSES as readonly unknown[]).includes(value);

/** Longer than any phrase Habits lists, unless its words are absurdly long. */
const MAX_PHRASE_LENGTH = 400;

/** What a list can hold: one word, or for `phrases` two or more with single spaces between. Numbers can be in a phrase. */
export const canIgnore = (lens: IgnoringLens, value: unknown): value is string =>
  lens === "phrases"
    ? typeof value === "string" && value.length <= MAX_PHRASE_LENGTH && /^[\p{L}\p{N}'’-]+(?: [\p{L}\p{N}'’-]+)+$/u.test(value)
    : isDictionaryWord(value);

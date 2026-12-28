// The words a novel's prose lenses leave alone. Shared by the page and the Worker so both accept
// the same values.

/** The lenses whose marks can be ignored. Rhythm marks sentences, so there's no word to ignore. */
export const IGNORING_LENSES = ["filter", "echoes", "adverbs", "dialogue"] as const;
export type IgnoringLens = (typeof IGNORING_LENSES)[number];

/** Lowercased words, in order, for each lens. */
export type ProseIgnored = Record<IgnoringLens, string[]>;

export const isIgnoringLens = (value: unknown): value is IgnoringLens =>
  (IGNORING_LENSES as readonly unknown[]).includes(value);

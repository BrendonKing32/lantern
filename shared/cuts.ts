// Limits on the passages a writer sets aside (docs/design/cuts.md), shared by the app and the Worker.

/** The longest passage one cut can hold, in characters as the editor counts them. */
export const MAX_CUT_CHARS = 50_000;
/** The most cuts one novel can hold, put-back ones included. */
export const MAX_CUTS = 2_000;
/** The longest note on a cut. */
export const MAX_CUT_NOTE_CHARS = 500;

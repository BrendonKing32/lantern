// Limits on revision rounds (docs/design/revision-rounds.md), shared by the app and the Worker.

/** The longest aim. A milestone is named after it, so it's also the longest milestone name. */
export const MAX_ROUND_NAME_CHARS = 120;
export const MAX_ROUND_NOTE_CHARS = 2_000;
/** How much of the book a round can aim to cut, as a whole percentage from 1. */
export const MAX_CUT_PERCENT = 50;

// Limits on revision rounds (docs/design/revision-rounds.md), shared by the app and the Worker.

/** The longest aim. A milestone is named after it, so it's also the longest milestone name. */
export const MAX_ROUND_NAME_CHARS = 120;
export const MAX_ROUND_NOTE_CHARS = 2_000;

import type { RecipientKind } from "./types";

/** How long each kind of recipient usually takes to reply, in days, when the writer doesn't say. */
export const DEFAULT_RESPONSE_DAYS: Record<RecipientKind, number | null> = {
  agent: 56,
  publisher: 90,
  magazine: 90,
  competition: null,
  other: null,
};

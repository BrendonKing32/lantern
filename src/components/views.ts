/** The novel view's views. Search has its own button, so it has no label here. */
export type View = "write" | "board" | "scenes" | "timeline" | "search" | "bible" | "submissions" | "analytics" | "revision";
export const VIEWS: View[] = ["write", "board", "scenes", "timeline", "search", "bible", "submissions", "analytics", "revision"];
export const VIEW_LABELS = [
  ["write", "Write"],
  ["board", "Corkboard"],
  ["scenes", "Scenes"],
  ["timeline", "Timeline"],
  ["bible", "Story Guide"],
  ["submissions", "Submissions"],
  ["analytics", "Analytics"],
  ["revision", "Revision pass"],
] as const;

import type { GuideEntry } from "../../shared/types";

/** How the connector's tools describe an entry's **Born**. */
export const BORN = "When a character was born, in the author's words. Lantern works out ages from a year (\"1862\"), " +
  "a month and year (\"June 1862\"), a full date (\"14 June 1862\"), or an age on a day for a story told in day numbers " +
  "(\"34 on Day 1\"); anything else is kept but gives no ages. Characters only.";

/** An entry's `born` as the connector shows it. Kept out of sight on an entry that isn't a character now. */
export const bornOf = (entry: Pick<GuideEntry, "kind" | "born">) => (entry.kind === "character" ? { born: entry.born } : {});

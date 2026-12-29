// The groups Search shows its results in, and what each result says about where it was found
// (docs/design/search-everything.md, section 3).
import type { PlanKind, PlanMatch, PlanSearch } from "../shared/types";
import { searchPattern, textMatches } from "../shared/textSearch";

export const SEARCH_GROUPS = [
  { id: "chapters", name: "Chapters", kinds: [] },
  { id: "synopses", name: "Synopses", kinds: ["synopsis"] },
  { id: "scenes", name: "Scene cards", kinds: ["scene"] },
  { id: "notes", name: "Notes", kinds: ["note", "feedback"] },
  { id: "guide", name: "Story Guide", kinds: ["entry", "series_entry", "relationship"] },
  { id: "threads", name: "Threads", kinds: ["thread"] },
  { id: "cuts", name: "Cuts", kinds: ["cut"] },
  { id: "letters", name: "Letters", kinds: ["letter"] },
  { id: "tasks", name: "To-do", kinds: ["task"] },
] as const satisfies readonly { id: string; name: string; kinds: readonly PlanKind[] }[];

export type SearchGroup = (typeof SEARCH_GROUPS)[number]["id"];
export const ALL_GROUPS: readonly SearchGroup[] = SEARCH_GROUPS.map((g) => g.id);

const KEY = "lantern:search-groups-off";

/** The groups to search, as last chosen on this device. What's kept is the ones turned off, so a new group starts on. */
export function rememberedGroups(): SearchGroup[] {
  try {
    const off: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(off) ? ALL_GROUPS.filter((id) => !off.includes(id)) : [...ALL_GROUPS];
  } catch {
    return [...ALL_GROUPS];
  }
}

export function rememberGroups(on: readonly SearchGroup[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(ALL_GROUPS.filter((id) => !on.includes(id))));
  } catch {
    /* only a convenience */
  }
}

export interface PlanGroup {
  id: SearchGroup;
  name: string;
  results: PlanMatch[];
  /** There are more than the results here. */
  more: boolean;
}

/** The planning results under their headings, for the groups turned on. Empty groups are included. */
export function planGroups({ results, more }: PlanSearch, on: readonly SearchGroup[]): PlanGroup[] {
  return SEARCH_GROUPS.filter((g) => g.id !== "chapters" && on.includes(g.id)).map(({ id, name, kinds }) => {
    const has = (kind: PlanKind) => (kinds as readonly PlanKind[]).includes(kind);
    return { id, name, results: results.filter((r) => has(r.kind)), more: more.some(has) };
  });
}

/** "Nothing in Cuts, Letters or To-do." */
export const nothingIn = (names: string[]) =>
  `Nothing in ${names.length > 1 ? `${names.slice(0, -1).join(", ")} or ${names.at(-1)}` : names[0]}.`;

const FIELDS: Record<PlanKind, Record<string, string>> = {
  synopsis: { synopsis: "in its synopsis" },
  scene: {
    title: "in its title", summary: "in its summary", pov: "in its point of view",
    characters: "in its characters", location: "in its location", story_time: "in when it happens",
  },
  note: { body: "in a note", quote: "in the passage a note is on" },
  feedback: { body: "in feedback on the whole chapter" },
  entry: { name: "in its name", aliases: "in its other names", body: "in its notes" },
  series_entry: { name: "in its name", aliases: "in its other names", body: "in its notes" },
  relationship: { label: "in their relationship", back_label: "in their relationship" },
  thread: { name: "in its name", note: "in its note" },
  cut: { body: "in a cut", note: "in the note on a cut", chapter_title: "in the title of a cut's chapter" },
  letter: { name: "in its name", content: "in its text" },
  task: { title: "in its title", notes: "in its notes" },
};

/** Where a result was found: "in its summary · 4 matches", "in a note · resolved". */
export function whereFound({ kind, field, matches, done }: PlanMatch): string {
  return [
    FIELDS[kind][field],
    kind === "series_entry" && "from the series",
    done && (kind === "task" ? "done" : "resolved"),
    matches > 1 && `${matches.toLocaleString()} matches`,
  ].filter(Boolean).join(" · ");
}

/** The excerpt in pieces, those that match the term marked. */
export function markMatches(excerpt: string, term: string, caseSensitive: boolean): { text: string; match: boolean }[] {
  // An excerpt is on one line, however the text was broken up.
  const wanted = term.replace(/\s+/g, " ");
  if (!wanted.trim()) return [{ text: excerpt, match: false }];
  const pieces: { text: string; match: boolean }[] = [];
  let at = 0;
  for (const { index, end } of textMatches(excerpt, searchPattern(wanted, caseSensitive))) {
    if (index > at) pieces.push({ text: excerpt.slice(at, index), match: false });
    pieces.push({ text: excerpt.slice(index, end), match: true });
    at = end;
  }
  if (at < excerpt.length) pieces.push({ text: excerpt.slice(at), match: false });
  return pieces;
}

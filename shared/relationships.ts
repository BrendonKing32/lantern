// Relationships between Story Guide entries (docs/design/relationships.md): a few of the writer's own
// words joining two entries, shown on both. Shared by the app and the Worker.

import type { EntryRelationship } from "./types";

/** The longest label, in characters. */
export const MAX_RELATIONSHIP_LABEL_CHARS = 60;
/** The most relationships one entry can have. */
export const MAX_ENTRY_RELATIONSHIPS = 100;

/** Two entries can't have the same first label twice in the same direction, whatever its case. */
export const sameLabel = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Where a live chapter comes in the book, and its title. */
export interface ChapterPlace { number: number; title: string }
/** The novel's live chapters by id, in reading order. */
export type ChapterPlaces = ReadonlyMap<string, ChapterPlace>;
export const chapterPlaces = (chapters: readonly { id: string; title: string }[]): ChapterPlaces =>
  new Map(chapters.map((c, i) => [c.id, { number: i + 1, title: c.title }]));

/** A copy kept on the device from before relationships had chapters leaves these out. */
type Held = Partial<Pick<EntryRelationship, "from_chapter_id" | "until_chapter_id">>;

/** The first and last chapters' numbers. A side with no chapter, or a deleted one, is open. */
function span({ from_chapter_id, until_chapter_id }: Held, chapters: ChapterPlaces) {
  const number = (id: string | null | undefined, open: number) => (id ? chapters.get(id)?.number : undefined) ?? open;
  return { from: number(from_chapter_id, 0), until: number(until_chapter_id, Infinity) };
}

/** Whether moving chapters has left it ending before it starts. It counts as always holding until that's fixed. */
export function endsBeforeStart(r: Held, chapters: ChapterPlaces): boolean {
  const { from, until } = span(r, chapters);
  return from > until;
}

/** Whether a relationship holds in a chapter, in reading order. It always does in one that isn't in the book. */
export function holdsIn(r: Held, chapterId: string, chapters: ChapterPlaces): boolean {
  const at = chapters.get(chapterId)?.number;
  const { from, until } = span(r, chapters);
  return at === undefined || from > until || (from <= at && at <= until);
}

/** Whether it holds in only some of the book. */
export function holdsInPart(r: Held, chapters: ChapterPlaces): boolean {
  const { from, until } = span(r, chapters);
  return from <= until && (from > 0 || until < Infinity);
}

/** "chapter 12, The wedding", or only its number when that's its whole title. */
export function chapterWords({ number, title }: ChapterPlace): string {
  const numbered = `chapter ${number}`;
  return !title.trim() || title.trim().toLowerCase() === numbered ? numbered : `${numbered}, ${title.trim()}`;
}

/** What follows a relationship's words: ", from chapter 12, The wedding", or "" when it always holds. */
export function heldWords({ from_chapter_id, until_chapter_id }: Held, chapters: ChapterPlaces): string {
  const side = (word: string, id: string | null | undefined) => {
    const chapter = id ? chapters.get(id) : undefined;
    return id ? `, ${word} ${chapter ? chapterWords(chapter) : "a deleted chapter"}` : "";
  };
  return side("from", from_chapter_id) + side("until", until_chapter_id);
}

/** A relationship as one of its entries shows it: the other entry's name, with words before or after it. */
export interface RelationshipLine<R> {
  relationship: R;
  other: { id: string; name: string };
  before: string;
  after: string;
  /** The chapters it holds in, as heldWords says them. */
  held: string;
}

type Joined = Pick<EntryRelationship, "owner" | "from" | "to" | "label" | "back_label"> & Held;

/**
 * An entry's relationships, in the order given (the order they were made), the series' after the
 * novel's own. `names` has every live entry's name by id; a relationship with an end that isn't in it
 * is left out. From the second entry, one with no second label reads "Mara: sister of Tom". Without
 * `chapters`, a line doesn't say when it holds.
 */
export function relationshipLines<R extends Joined>(
  entryId: string, relationships: readonly R[], names: ReadonlyMap<string, string>, chapters?: ChapterPlaces,
): RelationshipLine<R>[] {
  const lines = relationships.flatMap((relationship): RelationshipLine<R>[] => {
    const { from, to, label, back_label } = relationship;
    if (from !== entryId && to !== entryId) return [];
    const [own, name] = [names.get(entryId), names.get(from === entryId ? to : from)];
    if (own === undefined || name === undefined) return [];
    const held = chapters ? heldWords(relationship, chapters) : "";
    if (from === entryId) return [{ relationship, other: { id: to, name }, before: `${label} `, after: "", held }];
    const other = { id: from, name };
    return [back_label
      ? { relationship, other, before: `${back_label} `, after: "", held }
      : { relationship, other, before: "", after: `: ${label} ${own}`, held }];
  });
  return [...lines.filter((l) => l.relationship.owner === "novel"), ...lines.filter((l) => l.relationship.owner === "series")];
}

/** The line as plain text: "married to Tom Hale, from chapter 12, The wedding". */
export const lineText = (line: Pick<RelationshipLine<unknown>, "other" | "before" | "after" | "held">) =>
  `${line.before}${line.other.name}${line.after}${line.held}`;

/** Every entry's name by id. */
export const entryNames = (entries: readonly { id: string; name: string }[]): Map<string, string> =>
  new Map(entries.map((e) => [e.id, e.name]));

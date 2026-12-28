// Relationships between Story Guide entries (docs/design/relationships.md): a few of the writer's own
// words joining two entries, shown on both. Shared by the app and the Worker.

import type { EntryRelationship } from "./types";

/** The longest label, in characters. */
export const MAX_RELATIONSHIP_LABEL_CHARS = 60;
/** The most relationships one entry can have. */
export const MAX_ENTRY_RELATIONSHIPS = 100;

/** Two entries can't have the same first label twice in the same direction, whatever its case. */
export const sameLabel = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** A relationship as one of its entries shows it: the other entry's name, with words before or after it. */
export interface RelationshipLine<R> {
  relationship: R;
  other: { id: string; name: string };
  before: string;
  after: string;
}

type Joined = Pick<EntryRelationship, "owner" | "from" | "to" | "label" | "back_label">;

/**
 * An entry's relationships, in the order given (the order they were made), the series' after the
 * novel's own. `names` has every live entry's name by id; a relationship with an end that isn't in it
 * is left out. From the second entry, one with no second label reads "Mara: sister of Tom".
 */
export function relationshipLines<R extends Joined>(
  entryId: string, relationships: readonly R[], names: ReadonlyMap<string, string>,
): RelationshipLine<R>[] {
  const lines = relationships.flatMap((relationship): RelationshipLine<R>[] => {
    const { from, to, label, back_label } = relationship;
    if (from !== entryId && to !== entryId) return [];
    const [own, name] = [names.get(entryId), names.get(from === entryId ? to : from)];
    if (own === undefined || name === undefined) return [];
    if (from === entryId) return [{ relationship, other: { id: to, name }, before: `${label} `, after: "" }];
    const other = { id: from, name };
    return [back_label
      ? { relationship, other, before: `${back_label} `, after: "" }
      : { relationship, other, before: "", after: `: ${label} ${own}` }];
  });
  return [...lines.filter((l) => l.relationship.owner === "novel"), ...lines.filter((l) => l.relationship.owner === "series")];
}

/** The line as plain text: "sister of Tom Hale". */
export const lineText = (line: Pick<RelationshipLine<unknown>, "other" | "before" | "after">) =>
  `${line.before}${line.other.name}${line.after}`;

/** Every entry's name by id. */
export const entryNames = (entries: readonly { id: string; name: string }[]): Map<string, string> =>
  new Map(entries.map((e) => [e.id, e.name]));

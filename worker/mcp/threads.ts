// Plot threads as the connector shows them: read only (docs/design/plot-threads.md, step 3). No tool
// adds, changes, tags or deletes one.
import { threadRows } from "../../shared/plotThreads";
import type { PlotThread, SceneListing, SceneThread } from "../../shared/types";

/**
 * Characters of thread notes one outline can hold, however many threads there are, so notes can't
 * crowd out the outline itself. 50 threads with the longest notes would otherwise add 100,000.
 * Plants and payoffs have as much again for theirs.
 */
export const OUTLINE_NOTE_CHARS = 10_000;

/** The start of a long note, never ending in half of a two-unit character such as an emoji. */
const clipped = (note: string, limit: number) => `${note.slice(0, limit).replace(/[\uD800-\uDBFF]$/, "")}…`;

/**
 * Each item's note for get_outline. Notes are whole while they fit in OUTLINE_NOTE_CHARS together;
 * past that, any note over an equal share is cut and marked.
 */
export function outlineNotes(items: readonly { note: string }[]): { note: string; note_truncated?: true }[] {
  const total = items.reduce((sum, { note }) => sum + note.length, 0);
  const limit = total <= OUTLINE_NOTE_CHARS ? Infinity : Math.floor(OUTLINE_NOTE_CHARS / items.length);
  return items.map(({ note }) => note.length > limit ? { note: clipped(note, limit), note_truncated: true } : { note });
}

/** The novel's threads in the writer's order, for get_outline. */
export function outlineThreads(threads: readonly PlotThread[], { scenes, placeholders }: SceneListing, chapters: readonly { id: string }[]) {
  const notes = outlineNotes(threads);
  const rows = threadRows(threads, scenes, placeholders, chapters);
  return threads.map(({ name }, i) => ({ name, ...notes[i], resolved: rows[i].resolved }));
}

/**
 * A card's `threads`, by name, to spread into the card. A card with none has no such field, as in
 * create_scene receipts stored before the connector could read threads.
 */
export function cardThreads(threads: readonly Pick<PlotThread, "id" | "name">[], tags: readonly SceneThread[]) {
  const names = new Map(threads.map(({ id, name }) => [id, name]));
  const named = tags.flatMap(({ id, resolves }) => {
    const name = names.get(id);
    return name === undefined ? [] : [{ name, resolves }];
  });
  return named.length ? { threads: named } : {};
}

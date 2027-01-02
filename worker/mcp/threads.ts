// Plot threads as the connector shows them: read only (docs/design/plot-threads.md, step 3). No tool
// adds, changes, tags or deletes one.
import { threadRows } from "../../shared/plotThreads";
import type { PlotThread, SceneListing, SceneMeta, SceneThread } from "../../shared/types";

/**
 * Characters of thread notes one outline can hold, however many threads there are, so notes can't
 * crowd out the outline itself. 50 threads with the longest notes would otherwise add 100,000.
 */
export const OUTLINE_NOTE_CHARS = 10_000;

/** The start of a long note, never ending in half of a two-unit character such as an emoji. */
const clipped = (note: string, limit: number) => `${note.slice(0, limit).replace(/[\uD800-\uDBFF]$/, "")}…`;

/**
 * The novel's threads in the writer's order, for get_outline. Notes are whole while they fit in
 * OUTLINE_NOTE_CHARS together; past that, any note over an equal share is cut and marked.
 */
export function outlineThreads(threads: readonly PlotThread[], { scenes, placeholders }: SceneListing, chapters: readonly { id: string }[]) {
  const total = threads.reduce((sum, { note }) => sum + note.length, 0);
  const limit = total <= OUTLINE_NOTE_CHARS ? Infinity : Math.floor(OUTLINE_NOTE_CHARS / threads.length);
  const rows = threadRows(threads, scenes, placeholders, chapters);
  return threads.map(({ name, note }, i) => ({
    name,
    ...(note.length > limit ? { note: clipped(note, limit), note_truncated: true } : { note }),
    resolved: rows[i].resolved,
  }));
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

/**
 * A scene card as the write tools show it, with its threads named as get_outline names them. What it
 * plants and pays off is left out: the connector can't read those yet (docs/design/payoffs.md, step 3).
 */
export function shownScene(
  { project_id: _p, created_at: _c, updated_at: _u, threads: tags, payoffs: _marks, ...card }: SceneMeta,
  threads: readonly Pick<PlotThread, "id" | "name">[],
) {
  return { ...card, ...cardThreads(threads, tags) };
}

// Plot threads: story lines that run through a novel, tagged on scene cards (docs/design/plot-threads.md).
// Shared by the app and the Worker.

import type { SceneThread } from "./types";

/** The most threads one novel can hold. */
export const MAX_THREADS = 50;
/** The longest thread name, in characters. */
export const MAX_THREAD_NAME_CHARS = 80;
/** The longest note on a thread. */
export const MAX_THREAD_NOTE_CHARS = 2_000;

/**
 * A card's threads in one line, in the novel's thread order: "The debt, Mara and Tom (resolved here)".
 * A tag whose thread isn't in the list is left out. Empty when there is nothing to name.
 */
export function threadLine(threads: readonly { id: string; name: string }[], tags: readonly SceneThread[]): string {
  const byId = new Map(tags.map((tag) => [tag.id, tag]));
  return threads.flatMap(({ id, name }) => {
    const tag = byId.get(id);
    return tag ? [tag.resolves ? `${name} (resolved here)` : name] : [];
  }).join(", ");
}

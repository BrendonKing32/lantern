// Plot threads: story lines that run through a novel, tagged on scene cards (docs/design/plot-threads.md).
// Shared by the app and the Worker.

import type { SceneMeta, ScenePlaceholder, SceneThread } from "./types";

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

/** What putting scene cards in reading order needs from each. */
export type PlacedScene = Pick<SceneMeta, "id" | "chapter_id" | "in_text" | "passage_index" | "word_count" | "position">;
/** What working out the threads needs from a scene card. */
export type ThreadScene = PlacedScene & Pick<SceneMeta, "threads">;

/** One scene of the book in reading order: a passage of the text, or a card that isn't in the text. */
export interface SceneColumn<S extends PlacedScene = PlacedScene> {
  /** Null for a card that isn't in a chapter. */
  chapter_id: string | null;
  /** Null for a passage with no card. */
  scene: S | null;
  words: number;
  /** Words of the book before this scene, or null when the card isn't in the text. */
  at: number | null;
}

/**
 * Every scene in reading order: each chapter's passages, with and without cards, then its cards that
 * aren't in the text; and last the cards in no chapter. Plants and payoffs (shared/payoffs.ts) use it too. A card whose chapter isn't in the list is left out.
 */
export function sceneColumns<S extends PlacedScene>(
  scenes: readonly S[], placeholders: readonly ScenePlaceholder[], chapters: readonly { id: string }[],
): SceneColumn<S>[] {
  const cards = new Map<string | null, S[]>();
  for (const scene of scenes) {
    const group = cards.get(scene.chapter_id);
    if (group) group.push(scene);
    else cards.set(scene.chapter_id, [scene]);
  }
  const uncarded = new Map<string, ScenePlaceholder[]>();
  for (const passage of placeholders) {
    const group = uncarded.get(passage.chapter_id);
    if (group) group.push(passage);
    else uncarded.set(passage.chapter_id, [passage]);
  }

  const columns: SceneColumn<S>[] = [];
  let at = 0;
  const notInText = (chapterId: string | null, group: S[]) => {
    for (const scene of [...group].sort((a, b) => a.position - b.position)) {
      columns.push({ chapter_id: chapterId, scene, words: 0, at: null });
    }
  };
  for (const { id } of chapters) {
    const group = cards.get(id) ?? [];
    const passages = new Map<number, { scene: S | null; words: number }>();
    for (const passage of uncarded.get(id) ?? []) passages.set(passage.passage_index, { scene: null, words: passage.words });
    for (const scene of group) {
      if (scene.in_text && scene.passage_index !== null) passages.set(scene.passage_index, { scene, words: scene.word_count });
    }
    for (const [, { scene, words }] of [...passages].sort(([a], [b]) => a - b)) {
      columns.push({ chapter_id: id, scene, words, at });
      at += words;
    }
    notInText(id, group.filter((scene) => scene.passage_index === null || passages.get(scene.passage_index)?.scene !== scene));
  }
  notInText(null, cards.get(null) ?? []);
  return columns;
}

export interface ThreadPlace {
  scene_id: string;
  resolves: boolean;
  /** Words of the book before this scene, or null when the card isn't in the text. */
  at: number | null;
}

export interface ThreadRow {
  id: string;
  /** In reading order. */
  places: ThreadPlace[];
  resolved: boolean;
  /** The most words between two of its scenes in the text, and the scene where it returns. */
  longest_gap: { words: number; next: string } | null;
  /** Words from the end of its last scene in the text to the end of the book. */
  after_last: number | null;
}

/**
 * Where each thread appears, in the threads' own order. Gaps run from the end of one scene to the
 * start of the next, as Character appearances in Analytics measures them (shared/structure.ts):
 * scenes side by side have no gap between them.
 */
export function threadRows(
  threads: readonly { id: string }[], scenes: readonly ThreadScene[], placeholders: readonly ScenePlaceholder[], chapters: readonly { id: string }[],
): ThreadRow[] {
  const rows = new Map(threads.map(({ id }) => [id, {
    row: { id, places: [], resolved: false, longest_gap: null, after_last: null } as ThreadRow,
    end: null as number | null,
  }]));
  let bookWords = 0;
  for (const { scene, words, at } of sceneColumns(scenes, placeholders, chapters)) {
    if (at !== null) bookWords = at + words;
    for (const tag of scene?.threads ?? []) {
      const thread = rows.get(tag.id);
      if (!thread) continue;
      const { row, end } = thread;
      row.places.push({ scene_id: scene!.id, resolves: tag.resolves, at });
      if (tag.resolves) row.resolved = true;
      if (at === null) continue;
      if (end !== null && at - end > (row.longest_gap?.words ?? 0)) row.longest_gap = { words: at - end, next: scene!.id };
      thread.end = at + words;
    }
  }
  return [...rows.values()].map(({ row, end }) => ({ ...row, after_last: end === null ? null : bookWords - end }));
}

/** The cards without a deleted thread's tags. Cards that don't carry it are the same objects. */
export function withoutThread<S extends { threads: SceneThread[] }>(scenes: readonly S[], threadId: string): S[] {
  return scenes.map((scene) => scene.threads.some((tag) => tag.id === threadId)
    ? { ...scene, threads: scene.threads.filter((tag) => tag.id !== threadId) } : scene);
}

// By thread's plain sentences (docs/design/plot-threads.md, section 5).
import type { ThreadRow } from "../shared/plotThreads";
import { countOf } from "./bookStructure";

/** What a sentence needs to name a scene: its title, and its chapter's number or null. */
export interface NamedScene { title: string; chapter: number | null }

const inChapter = (scene: NamedScene | undefined) => scene?.chapter ? `in chapter ${scene.chapter}` : "in a scene that isn't in a chapter";

/** "9 scenes. Longest gap 18,200 words, before The ferry in chapter 12. Not resolved; last seen in chapter 14, 22,000 words before the end." */
export function threadSummary(row: ThreadRow, scenes: ReadonlyMap<string, NamedScene>): string {
  if (!row.places.length) return "No scenes yet. Tick it on the scene cards that carry it.";
  const sentences = [`${countOf(row.places.length, "scene")}.`];
  if (row.longest_gap) {
    const next = scenes.get(row.longest_gap.next);
    sentences.push(`Longest gap ${countOf(row.longest_gap.words, "word")}, before ${next?.title} ${inChapter(next)}.`);
  }
  const resolving = row.places.filter((place) => place.resolves).at(-1);
  const last = row.places.filter((place) => place.at !== null).at(-1);
  const state = resolving ? `Resolved ${inChapter(scenes.get(resolving.scene_id))}` : "Not resolved";
  if (!last) return [...sentences, `${state}; none of its scenes are in the text yet.`].join(" ");
  const end = row.after_last ? `${countOf(row.after_last, "word")} before the end` : "at the end of the book";
  sentences.push(last === resolving ? `${state}, ${end}.` : `${state}; last seen ${inChapter(scenes.get(last.scene_id))}, ${end}.`);
  return sentences.join(" ");
}

/** A dot's name: "The debt, in The ferry, chapter 4, resolved here". */
export function dotName(thread: string, scene: NamedScene, place: { resolves: boolean; at: number | null }): string {
  return [
    thread, `in ${scene.title}`, scene.chapter ? `chapter ${scene.chapter}` : "not in a chapter",
    ...(scene.chapter && place.at === null ? ["not in the text"] : []), ...(place.resolves ? ["resolved here"] : []),
  ].join(", ");
}

/** What deleting a thread, or something else scene cards carry, asks first. */
export function deleteThreadConfirm(name: string, cards: number, it = "this thread"): string {
  if (!cards) return `Delete “${name}”? No scene cards carry it.`;
  return `Delete “${name}”? Its ${cards === 1 ? "scene card stays" : `${cards} scene cards stay`}, without ${it}.`;
}

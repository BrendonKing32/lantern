import type { SceneMeta } from "./types";

// Shared by the novel timeline (src/timeline.ts) and the series timeline (shared/seriesTimeline.ts).

/** Scene numbers in chapter order, indexed once for all timeline rows. */
export function sceneOrderNumbers(scenes: Pick<SceneMeta, "id" | "chapter_id" | "position">[]): Map<string, number> {
  const byChapter = new Map<string, Pick<SceneMeta, "id" | "chapter_id" | "position">[]>();
  for (const scene of scenes) {
    if (!scene.chapter_id) continue;
    const cards = byChapter.get(scene.chapter_id) ?? [];
    cards.push(scene);
    byChapter.set(scene.chapter_id, cards);
  }
  const numbers = new Map<string, number>();
  for (const cards of byChapter.values()) {
    cards.sort((a, b) => a.position - b.position);
    cards.forEach((scene, index) => numbers.set(scene.id, index + 1));
  }
  return numbers;
}

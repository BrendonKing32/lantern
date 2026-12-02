import type { BookStructure, ChapterRevisionStatus, Length, SceneStatus, StructureChapter, StructureScene } from "../shared/types";

const n = (value: number) => value.toLocaleString("en-US");
const plural = (count: number, one: string, many = `${one}s`) => `${n(count)} ${count === 1 ? one : many}`;

/** "Long, about 2.3× your typical chapter", or "" when unmarked. */
export function markLabel(words: number, median: number | null, length: Length, of: "chapter" | "scene"): string {
  if (!length || !median) return "";
  const ratio = (words / median).toFixed(1);
  return `${length === "long" ? "Long" : "Short"}, about ${ratio}× your typical ${of}`;
}

/** A scene's name: its card's title, else "Scene 3". */
export const sceneName = (scene: StructureScene) => scene.title?.trim() || `Scene ${scene.passage_index + 1}`;

/** A whole-number percentage of the book. */
export const share = (words: number, total: number) => (total ? Math.round((words / total) * 100) : 0);

export const sceneCount = (s: BookStructure) => s.chapters.reduce((count, c) => count + c.scenes.length, 0);

/** Chapters under their act headings, in reading order; chapters with no act sit under none. */
export function actGroups(s: BookStructure): { act: BookStructure["acts"][number] | null; chapters: StructureChapter[] }[] {
  const groups: { act: BookStructure["acts"][number] | null; chapters: StructureChapter[] }[] = [];
  for (const chapter of s.chapters) {
    const act = s.acts.find((a) => a.id === chapter.act_id) ?? null;
    const last = groups[groups.length - 1];
    if (last && last.act?.id === act?.id) last.chapters.push(chapter);
    else groups.push({ act, chapters: [chapter] });
  }
  return groups;
}

export const STATUS_NAMES: Record<ChapterRevisionStatus, string> = { drafting: "Drafting", revising: "Revising", done: "Done" };
export const SCENE_STATUS_NAMES: Record<SceneStatus, string> = { planned: "planned", drafted: "drafted", revising: "revising", done: "done" };

/** "Done 12 chapters · 31,050 words (33%)". */
export function statusLine(s: BookStructure, status: ChapterRevisionStatus): string {
  const t = s.status[status];
  return `${STATUS_NAMES[status]} ${plural(t.chapters, "chapter")} · ${plural(t.words, "word")} (${share(t.words, s.words)}%)`;
}

/** "Scene cards: 20 planned · 64 drafted · 22 revising · 12 done", plus "· 4 unassigned". */
export function sceneCardLine(s: BookStructure): string {
  const parts = (Object.keys(SCENE_STATUS_NAMES) as SceneStatus[]).map((k) => `${n(s.scene_status[k])} ${SCENE_STATUS_NAMES[k]}`);
  if (s.unassigned) parts.push(`${n(s.unassigned)} unassigned`);
  return `Scene cards: ${parts.join(" · ")}`;
}

/** The note shown when there's too little text to mark lengths, or "". */
export function minimumNote(s: BookStructure): string {
  if (!s.marks_chapters) return "Lengths are marked once the book has 5 chapters with text.";
  if (!s.marks_scenes) return "Scene lengths are marked once the book has 8 scenes with text.";
  return "";
}

export { plural as countOf };

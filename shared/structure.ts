import type { Act, BookStructure, ChapterMeta, Length, SceneMeta, StructureChapter } from "./types";
import type { Passage } from "./scenes";

export type { BookStructure, Length, StructureChapter, StructureScene } from "./types";

export interface StructureInput {
  acts: Act[];
  /** In book order, with each chapter's passages from splitScenes. */
  chapters: { chapter: ChapterMeta; text: string; passages: Passage[] }[];
  /** Every visible card, with passage_index set for in-text cards (as sceneListing gives them). */
  scenes: SceneMeta[];
}

/** Marks need at least this many non-empty chapters, or scenes. */
export const MIN_CHAPTERS = 5;
export const MIN_SCENES = 8;

/** The middle of the non-zero values; the rounded mean of the middle two for an even count. */
export function median(values: number[]): number | null {
  const sorted = values.filter((v) => v > 0).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

/** "long" at twice the median or more, "short" at half or less; never for empty text or without marks. */
export function lengthMark(words: number, median: number | null, marks: boolean): Length {
  if (!words || !marks || !median) return null;
  if (words >= 2 * median) return "long";
  if (words <= median / 2) return "short";
  return null;
}

export function measureBook({ acts, chapters, scenes }: StructureInput): BookStructure {
  const inText = new Map<string, SceneMeta>();
  for (const s of scenes) {
    if (s.in_text && s.chapter_id && s.passage_index !== null) inText.set(`${s.chapter_id}:${s.passage_index}`, s);
  }
  const onPassage = (s: SceneMeta) => s.passage_index !== null && inText.get(`${s.chapter_id}:${s.passage_index}`)?.id === s.id;
  const chapterWords = chapters.map((c) => c.chapter.word_count);
  const sceneWords = chapters.flatMap((c) => c.passages.map((p) => p.words));
  const medianChapter = median(chapterWords);
  const medianScene = median(sceneWords);
  const marksChapters = chapterWords.filter((w) => w > 0).length >= MIN_CHAPTERS;
  const marksScenes = sceneWords.filter((w) => w > 0).length >= MIN_SCENES;

  const measured: StructureChapter[] = chapters.map(({ chapter, passages }) => ({
    id: chapter.id,
    title: chapter.title,
    act_id: chapter.act_id,
    revision_status: chapter.revision_status,
    words: chapter.word_count,
    length: lengthMark(chapter.word_count, medianChapter, marksChapters),
    scenes: passages.map((p) => {
      const card = inText.get(`${chapter.id}:${p.index}`) ?? null;
      return {
        passage_index: p.index,
        words: p.words,
        length: lengthMark(p.words, medianScene, marksScenes),
        card_id: card?.id ?? null,
        title: card?.title ?? null,
        status: card?.status ?? null,
      };
    }),
    not_in_text: scenes.filter((s) => s.chapter_id === chapter.id && !onPassage(s)).length,
  }));

  const status: BookStructure["status"] = {
    drafting: { chapters: 0, words: 0 },
    revising: { chapters: 0, words: 0 },
    done: { chapters: 0, words: 0 },
  };
  for (const c of measured) {
    status[c.revision_status].chapters++;
    status[c.revision_status].words += c.words;
  }
  const sceneStatus: BookStructure["scene_status"] = { planned: 0, drafted: 0, revising: 0, done: 0 };
  for (const s of scenes) sceneStatus[s.status]++;

  return {
    words: measured.reduce((n, c) => n + c.words, 0),
    median_chapter: medianChapter,
    median_scene: medianScene,
    marks_chapters: marksChapters,
    marks_scenes: marksScenes,
    acts: [...acts]
      .sort((a, b) => a.position - b.position)
      .map((a) => ({ id: a.id, title: a.title, words: measured.filter((c) => c.act_id === a.id).reduce((n, c) => n + c.words, 0) })),
    chapters: measured,
    status,
    scene_status: sceneStatus,
    unassigned: scenes.filter((s) => s.chapter_id === null).length,
  };
}

import type { Act, BookStructure, ChapterMeta, CharacterAppearances, GuideEntry, Length, SceneMeta, ShareRow, StructureChapter } from "./types";
import type { Passage } from "./scenes";
import { dialogueWords } from "./dialogue";
import { bySpelling, cardNames, type NameResolver } from "./sceneNames";

export type { BookStructure, Length, ShareRow, StructureChapter, StructureScene } from "./types";

export interface StructureInput {
  acts: Act[];
  /** In book order, with each chapter's passages from splitScenes. */
  chapters: { chapter: ChapterMeta; text: string; passages: Passage[] }[];
  /** Every visible card, with passage_index set for in-text cards (as sceneListing gives them). */
  scenes: SceneMeta[];
  /** Finds the Story Guide entry a name on a card means. Without it, names match by spelling only. */
  resolve?: NameResolver;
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

export function measureBook({ acts, chapters, scenes, resolve = bySpelling }: StructureInput): BookStructure {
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

  const measured: StructureChapter[] = chapters.map(({ chapter, text, passages }) => ({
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
        pov: card?.pov.trim() ?? "",
        location: card?.location.trim() ?? "",
        dialogue_words: dialogueWords(text.slice(p.start, p.end)),
      };
    }),
    not_in_text: scenes.filter((s) => s.chapter_id === chapter.id && !onPassage(s)).length,
    dialogue_words: dialogueWords(text),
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

  // Every passage in reading order, for shares and absences.
  const passages = measured.flatMap((c) => c.scenes.map((scene) => ({ chapter: c.id, scene })));
  const carded = passages.filter((p) => p.scene.card_id !== null);
  const notInText = scenes.filter((s) => !onPassage(s));
  const sum = (list: { scene: { words: number } }[]) => list.reduce((n, p) => n + p.scene.words, 0);

  return {
    pov: shareRows(passages, notInText, "pov", true, resolve),
    locations: shareRows(passages, notInText, "location", false, resolve),
    characters: characterAppearances(passages, inText, resolve),
    carded_words: sum(carded),
    no_pov_words: sum(carded.filter((p) => !p.scene.pov)),
    no_location_words: sum(carded.filter((p) => !p.scene.location)),
    uncarded_words: sum(passages.filter((p) => p.scene.card_id === null)),
    dialogue_words: measured.reduce((n, c) => n + c.dialogue_words, 0),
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

type Placed = { chapter: string; scene: StructureChapter["scenes"][number] };

function characterAppearances(passages: Placed[], cards: Map<string, SceneMeta>, resolve: NameResolver): CharacterAppearances[] {
  const characters = new Map<string, { row: CharacterAppearances; end: number }>();
  let offset = 0;
  for (const { chapter, scene } of passages) {
    const card = cards.get(`${chapter}:${scene.passage_index}`);
    const seen = new Set<string>();
    for (const typed of card ? cardNames(card).characters : []) {
      const { key, name, entry } = resolve(typed);
      // Two names on one card can be the same person.
      if (seen.has(key)) continue;
      seen.add(key);
      const next = { chapter_id: chapter, passage_index: scene.passage_index };
      const character = characters.get(key);
      if (character) {
        const words = offset - character.end;
        if (words > (character.row.longest_gap?.words ?? 0)) character.row.longest_gap = { words, next };
        character.row.scenes.push(next);
        character.end = offset + scene.words;
      } else {
        characters.set(key, { row: { name, entry_id: entry?.id ?? null, scenes: [next], longest_gap: null }, end: offset + scene.words });
      }
    }
    offset += scene.words;
  }
  return [...characters.values()].map(({ row }) => row)
    .sort((a, b) => b.scenes.length - a.scenes.length || a.name.localeCompare(b.name));
}

/** Each point of view's (or location's) words, scenes, chapters and, for points of view, longest absence. */
function shareRows(passages: Placed[], notInText: SceneMeta[], field: "pov" | "location", absences: boolean, resolve: NameResolver): ShareRow[] {
  const groups = new Map<string, { entry: GuideEntry | null; spellings: Map<string, { words: number; order: number }>; at: number[]; not_in_text: number }>();
  let order = 0;
  const group = (name: string) => {
    const { key, entry } = resolve(name);
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { entry, spellings: new Map(), at: [], not_in_text: 0 }));
    return g;
  };
  const spell = (g: ReturnType<typeof group>, name: string, words: number) => {
    const s = g.spellings.get(name) ?? { words: 0, order: order++ };
    s.words += words;
    g.spellings.set(name, s);
  };
  passages.forEach((p, i) => {
    const name = p.scene[field];
    if (!name) return;
    const g = group(name);
    g.at.push(i);
    spell(g, name, p.scene.words);
  });
  for (const card of notInText) {
    const name = card[field].trim();
    if (!name) continue;
    const g = group(name);
    g.not_in_text++;
    spell(g, name, 0);
  }

  const rows: ShareRow[] = [...groups.values()].map((g) => {
    const name = g.entry?.name ?? [...g.spellings].sort((a, b) => b[1].words - a[1].words || a[1].order - b[1].order)[0][0];
    const words = g.at.reduce((n, i) => n + passages[i].scene.words, 0);
    return {
      name,
      entry_id: g.entry?.id ?? null,
      words,
      scenes: g.at.length,
      not_in_text: g.not_in_text,
      chapters: [...new Set(g.at.map((i) => passages[i].chapter))],
      absence: absences ? longestAbsence(passages, g.at) : null,
    };
  });
  return rows.sort((a, b) => b.words - a.words);
}

/** The longest run of words between passages at `at`, including from the book's start and to its end. */
function longestAbsence(passages: Placed[], at: number[]): ShareRow["absence"] {
  if (!at.length) return null;
  const run = (from: number, to: number) => passages.slice(from, to).reduce((n, p) => n + p.scene.words, 0);
  let best: NonNullable<ShareRow["absence"]> = { words: run(0, at[0]), after_chapter: null, before_chapter: passages[at[0]].chapter };
  const consider = (words: number, after: string | null, before: string | null) => {
    if (words > best.words) best = { words, after_chapter: after, before_chapter: before };
  };
  for (let k = 1; k < at.length; k++) consider(run(at[k - 1] + 1, at[k]), passages[at[k - 1]].chapter, passages[at[k]].chapter);
  const last = at[at.length - 1];
  consider(run(last + 1, passages.length), passages[last].chapter, null);
  return best;
}

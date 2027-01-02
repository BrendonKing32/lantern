// What Go to finds, and in what order (docs/design/go-to.md, section 2). It looks at names only;
// Search finds words in the book.
import { groupShelf } from "./series";
import { hiddenSeriesEntries, isSeriesEntry } from "../shared/wikilinks";
import type { BibleEntry, ChapterMeta, GuideEntry, PlotThread, ProjectSummary, SceneMeta, Series, SeriesEntry } from "../shared/types";

export const MAX_RESULTS = 12;
/** How many of those are other novels when the open one has enough places to fill the list. */
export const MAX_OTHER_NOVELS = 3;
export const MAX_RECENT = 5;

export type PlaceKind = "chapter" | "scene" | "entry" | "series_entry" | "thread" | "view" | "novel" | "series_guide" | "series_search" | "series_timeline";

/** Somewhere to go. */
export interface Place {
  /** Its kind and id, to remember it by. */
  key: string;
  kind: PlaceKind;
  id: string;
  name: string;
  /** What kind of place it is and where: "Scene · 3. The storm". */
  detail: string;
}

/** A place with its names ready to compare with what's typed. */
interface IndexedPlace {
  place: Place;
  names: string[];
  otherNames: readonly string[];
  /** A chapter's number, matched only as a whole. */
  number: string | null;
}

export type GoToIndex = readonly IndexedPlace[];

export interface GoToLists {
  /** In book order. */
  chapters: readonly Pick<ChapterMeta, "id" | "title">[];
  scenes: readonly Pick<SceneMeta, "id" | "title" | "chapter_id" | "position">[];
  entries: readonly BibleEntry[];
  seriesEntries: readonly SeriesEntry[];
  threads: readonly Pick<PlotThread, "id" | "name">[];
  /** Each view and its name in the menu. */
  views: readonly (readonly [id: string, name: string])[];
}

export interface GoToResult {
  place: Place;
  /** The entry's other name, when that is what matched. */
  also?: string;
}

// Letters that are their own, not a letter with a mark, so taking marks off leaves them.
const LETTERS: Record<string, string> = { ø: "o", ł: "l", đ: "d", ß: "ss", æ: "ae", œ: "oe", "’": "'" };

/** A name without case or accents: "Zoë" and "zoe" are the same. */
export const foldName = (text: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[øłđßæœ’]/g, (c) => LETTERS[c]).replace(/\s+/g, " ").trim();

export const placeKey = (kind: PlaceKind, id: string) => `${kind}:${id}`;

const indexed = (kind: PlaceKind, id: string, name: string, detail: string, otherNames: readonly string[] = [], number: string | null = null): IndexedPlace =>
  ({ place: { key: placeKey(kind, id), kind, id, name, detail }, names: [name, ...otherNames].map(foldName), otherNames, number });

const entryKind = ({ kind }: GuideEntry) => kind[0].toUpperCase() + kind.slice(1);

/** Everywhere there is to go: by kind, then in book or list order, which is how ties are settled. */
export function goToIndex({ chapters, scenes, entries, seriesEntries, threads, views }: GoToLists): GoToIndex {
  const index: IndexedPlace[] = [];
  const add = (...place: Parameters<typeof indexed>) => index.push(indexed(...place));

  const numbers = new Map(chapters.map((c, i) => [c.id, i]));
  chapters.forEach((c, i) => add("chapter", c.id, c.title, `Chapter ${i + 1}`, [], String(i + 1)));
  // Cards in no chapter come after the book's.
  const order = (chapterId: string | null) => (chapterId === null ? chapters.length : numbers.get(chapterId)!);
  scenes
    .filter((s) => s.chapter_id === null || numbers.has(s.chapter_id))
    .sort((a, b) => order(a.chapter_id) - order(b.chapter_id) || a.position - b.position)
    .forEach((s) => {
      const where = s.chapter_id === null ? "Not in a chapter" : `${order(s.chapter_id) + 1}. ${chapters[order(s.chapter_id)].title}`;
      add("scene", s.id, s.title || "Untitled scene", `Scene · ${where}`);
    });
  // A series entry that no link in this novel can reach is hidden here too.
  const hidden = hiddenSeriesEntries([...entries], [...seriesEntries]);
  for (const e of [...entries, ...seriesEntries.filter((s) => !hidden.has(s.id))]) {
    const series = isSeriesEntry(e);
    add(series ? "series_entry" : "entry", e.id, e.name, `${entryKind(e)}${series ? " · from the series" : ""}`, e.aliases);
  }
  threads.forEach((t) => add("thread", t.id, t.name, "Thread"));
  views.forEach(([id, name]) => add("view", id, name, "View"));
  return index;
}

/** The novels on the shelf, in its order, without archived ones or the one that's open. */
export function novelIndex(projects: readonly ProjectSummary[], series: readonly Series[], openId?: string): GoToIndex {
  const { groups, standalone, placeOf } = groupShelf([...projects], [...series]);
  return [...groups.flatMap((g) => g.books), ...standalone].filter((p) => p.id !== openId).map((p) => {
    const place = placeOf.get(p.id);
    return indexed("novel", p.id, p.title, place ? `Novel · Book ${place.number} of ${place.series.title}` : "Novel");
  });
}

/** What the shelf finds: its novels, then each series' pages by the names on their buttons. */
export const shelfIndex = (projects: readonly ProjectSummary[], series: readonly Series[]): GoToIndex => [
  ...novelIndex(projects, series),
  ...series.flatMap((s) => [
    indexed("series_guide", s.id, `${s.title}: Story Guide`, "Series"),
    indexed("series_search", s.id, `${s.title}: Search series`, "Series"),
    indexed("series_timeline", s.id, `${s.title}: Timeline`, "Series"),
  ]),
];

// How well a name matches, best first.
const WHOLE = 0;
const START = 1;
const WORD_START = 2;
const ANYWHERE = 3;
const NO_MATCH = 4;

const LETTER_OR_NUMBER = /[\p{L}\p{N}]/u;

/** Where a typed word is in a name: at the start of a word, anywhere, or not at all. */
function wordMatch(name: string, word: string): number {
  let at = name.indexOf(word);
  if (at < 0) return NO_MATCH;
  for (; at >= 0; at = name.indexOf(word, at + 1)) {
    if (at === 0 || !LETTER_OR_NUMBER.test(name[at - 1])) return WORD_START;
  }
  return ANYWHERE;
}

function nameMatch(name: string, typed: string, words: readonly string[], number: string | null): number {
  if (name === typed || number === typed) return WHOLE;
  if (name.startsWith(typed)) return START;
  let worst = WORD_START;
  for (const word of words) {
    const match = word === number ? WORD_START : wordMatch(name, word);
    if (match === NO_MATCH) return NO_MATCH;
    worst = Math.max(worst, match);
  }
  return worst;
}

/**
 * The places whose names have every word typed, at most 12 of them, and how many there are in all.
 * Other novels come under the places in this one.
 */
export function goToResults(index: GoToIndex, text: string, novels: GoToIndex = []): { results: GoToResult[]; found: number } {
  const typed = foldName(text);
  if (!typed) return { results: [], found: 0 };
  const here = bestMatches(index, typed);
  const others = bestMatches(novels, typed);
  const kept = Math.min(others.results.length, Math.max(MAX_OTHER_NOVELS, MAX_RESULTS - here.results.length));
  return {
    results: [...here.results.slice(0, MAX_RESULTS - kept), ...others.results.slice(0, kept)],
    found: here.found + others.found,
  };
}

function bestMatches(index: GoToIndex, typed: string): { results: GoToResult[]; found: number } {
  const words = typed.split(" ");
  const ranked: GoToResult[][] = [[], [], [], []];
  let found = 0;
  for (const { place, names, otherNames, number } of index) {
    let best = NO_MATCH;
    let by = 0;
    names.forEach((name, i) => {
      const match = nameMatch(name, typed, words, number);
      if (match < best) [best, by] = [match, i];
    });
    if (best === NO_MATCH) continue;
    found++;
    if (ranked[best].length === MAX_RESULTS) continue;
    // "Mara Hale" typed as "mara" is its own explanation, even if "Mara" is an other name too.
    const named = by === 0 || nameMatch(names[0], typed, words, number) !== NO_MATCH;
    ranked[best].push(named ? { place } : { place, also: otherNames[by - 1] });
  }
  return { results: ranked.flat().slice(0, MAX_RESULTS), found };
}

/** The places chosen lately that are still there, newest first, without those open now. */
export function recentPlaces(index: GoToIndex, recent: readonly string[], open: readonly string[]): GoToResult[] {
  const wanted = recent.filter((key) => !open.includes(key));
  const places = new Map(index.filter(({ place }) => wanted.includes(place.key)).map(({ place }) => [place.key, place]));
  return wanted.flatMap((key) => {
    const place = places.get(key);
    return place ? [{ place }] : [];
  });
}

/** The places chosen lately, with this one newest. */
export const withRecent = (recent: readonly string[], key: string) => [key, ...recent.filter((k) => k !== key)].slice(0, MAX_RECENT);

/** Ctrl+Alt+G (⌘⌥G on a Mac), alongside Lantern's other Ctrl+Alt shortcuts. */
export function isGoToShortcut(e: Pick<KeyboardEvent, "code" | "key" | "altKey" | "shiftKey" | "metaKey" | "ctrlKey">): boolean {
  // On a Mac, Option changes e.key (⌥G types “©”), so match the physical key too.
  const isG = e.code === "KeyG" || e.key.toLowerCase() === "g";
  return isG && e.altKey && !e.shiftKey && (e.metaKey || e.ctrlKey);
}

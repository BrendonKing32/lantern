import { sceneOrderNumbers } from "./sceneOrder";
import { formatStoryTime, parseStoryTime, type StoryTime } from "./storyTime";
import type { SeriesBook, SeriesTimeline, SeriesTimelineScene } from "./types";

// The series timeline: scene cards from every novel in a series, read with the novel timeline's
// parser (shared/storyTime.ts). Calendar dates mean the same in every novel, so dated cards share
// one list in story order. Day numbers count from each novel's own Day 1, so they're never
// compared across novels: each novel's day-numbered cards keep a list of their own. Cards with
// no story time, or one Lantern can't read, go under No story time. Ties, and everything
// without a time, follow series book order, then chapter order, then scene order. The app's
// Timeline page and the connector's get_series_timeline both arrange cards with this code.

export interface SeriesEvent {
  scene: SeriesTimelineScene;
  book: SeriesBook;
  /** The chapter it's in, numbered within its novel, or null for a card not in a chapter. */
  chapter: { id: string; title: string; number: number } | null;
  /** Its place among its chapter's cards, from 1, or null when not in a chapter. */
  sceneNumber: number | null;
  /** The story time as Lantern reads it, or null. */
  time: StoryTime | null;
  /** How Lantern reads it ("Thursday 14 June 1888, 21:30"), shown beside the writer's own words. */
  normalized: string | null;
  /** Position in series reading order: book, then chapter, then scene. */
  reading: number;
}

export interface ArrangedSeriesTimeline {
  /** Cards with a calendar date, in story order across the series. */
  dated: SeriesEvent[];
  /** Cards with a day number, one list per novel in book order, each in story order. */
  days: { book: SeriesBook; events: SeriesEvent[] }[];
  /** Cards with no story time, or one Lantern can't read, in reading order. */
  unknown: SeriesEvent[];
}

export function arrangeSeriesTimeline({ books, chapters, scenes }: SeriesTimeline): ArrangedSeriesTimeline {
  const bookOrder = new Map(books.map((book, i) => [book.id, i]));
  const chapterInfo = new Map<string, { id: string; title: string; number: number; position: number }>();
  const counts = new Map<string, number>();
  for (const chapter of [...chapters].sort((a, b) => a.position - b.position)) {
    const number = (counts.get(chapter.project_id) ?? 0) + 1;
    counts.set(chapter.project_id, number);
    chapterInfo.set(chapter.id, { id: chapter.id, title: chapter.title, number, position: chapter.position });
  }
  const placed = scenes.filter((scene) => bookOrder.has(scene.project_id));
  const sceneNumbers = sceneOrderNumbers(placed.map((scene) =>
    ({ ...scene, chapter_id: scene.chapter_id && chapterInfo.has(scene.chapter_id) ? scene.chapter_id : null })));
  // Reading order: book, then chapter (cards not in a chapter after the novel's chapters), then card.
  const ordered = [...placed].sort((a, b) =>
    bookOrder.get(a.project_id)! - bookOrder.get(b.project_id)!
    || (chapterInfo.get(a.chapter_id ?? "")?.number ?? Infinity) - (chapterInfo.get(b.chapter_id ?? "")?.number ?? Infinity)
    || a.position - b.position
    || a.id.localeCompare(b.id));
  const events: SeriesEvent[] = ordered.map((scene, reading) => {
    const chapter = chapterInfo.get(scene.chapter_id ?? "");
    const time = parseStoryTime(scene.story_time);
    return {
      scene,
      book: books[bookOrder.get(scene.project_id)!],
      chapter: chapter ? { id: chapter.id, title: chapter.title, number: chapter.number } : null,
      sceneNumber: chapter ? sceneNumbers.get(scene.id) ?? null : null,
      time,
      normalized: time ? formatStoryTime(time) : null,
      reading,
    };
  });
  const byTime = (a: SeriesEvent, b: SeriesEvent) => a.time!.at - b.time!.at || a.reading - b.reading;
  const dated = events.filter((e) => e.time?.kind === "date").sort(byTime);
  const days = books
    .map((book) => ({ book, events: events.filter((e) => e.book.id === book.id && e.time?.kind === "day").sort(byTime) }))
    .filter((group) => group.events.length > 0);
  const unknown = events.filter((e) => !e.time);
  return { dated, days, unknown };
}

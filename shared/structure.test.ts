import { describe, expect, it } from "vitest";
import type { Act, BibleEntry, ChapterMeta, SceneMeta, SeriesEntry } from "./types";
import { nameResolver } from "./sceneNames";
import { guideIndex } from "./wikilinks";
import { splitScenes } from "./scenes";
import { lengthMark, measureBook, median } from "./structure";

const chapter = (id: string, words: number, over: Partial<ChapterMeta> = {}): ChapterMeta => ({
  id, project_id: "p", title: `Chapter ${id}`, synopsis: "", position: 0, word_count: words, version: 1,
  updated_at: "", act_id: null, revision_status: "drafting", ...over,
});
const card = (id: string, over: Partial<SceneMeta> = {}): SceneMeta => ({
  id, project_id: "p", chapter_id: "a", title: `Card ${id}`, summary: "", pov: "", location: "", characters: "", status: "planned",
  position: 0, in_text: false, word_count: 0, excerpt: "", passage_index: null, unconfirmed: false, unlinked_at: null,
  merged_into: null, story_time: "", story_duration: "", story_kind: null, story_at: null, story_precision: null,
  story_minutes: null, threads: [], payoffs: [], created_at: "", updated_at: "", ...over,
});
const words = (n: number) => Array.from({ length: n }, () => "word").join(" ");
const entry = (c: ChapterMeta, text: string) => ({ chapter: c, text, passages: splitScenes(text) });

describe("median", () => {
  it("takes the middle, or the rounded mean of the middle two, ignoring zeros", () => {
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 2, 3])).toBe(3); // (2 + 3) / 2 rounded
    expect(median([0, 0, 10, 20])).toBe(15);
    expect(median([0, 0])).toBeNull();
    expect(median([])).toBeNull();
  });
});

describe("lengthMark", () => {
  it("marks at exactly twice and half the median, and not just inside", () => {
    expect(lengthMark(200, 100, true)).toBe("long");
    expect(lengthMark(199, 100, true)).toBeNull();
    expect(lengthMark(50, 100, true)).toBe("short");
    expect(lengthMark(51, 100, true)).toBeNull();
  });

  it("never marks empty text, too small a book or no median", () => {
    expect(lengthMark(0, 100, true)).toBeNull();
    expect(lengthMark(500, 100, false)).toBeNull();
    expect(lengthMark(500, null, true)).toBeNull();
  });
});

describe("measureBook", () => {
  it("turns passages into scenes named and statused by their in-text cards", () => {
    const text = `${words(3)}\n\n***\n\n${words(5)}\n\n***\n\n${words(2)}`;
    const book = measureBook({
      acts: [],
      chapters: [entry(chapter("a", 10), text)],
      scenes: [
        card("second", { in_text: true, passage_index: 1, status: "revising", title: "The quay" }),
        card("plan", { status: "done" }),
        card("plan2"),
      ],
    });
    expect(book.chapters[0].scenes).toMatchObject([
      { passage_index: 0, words: 3, length: null, card_id: null, title: null, status: null },
      { passage_index: 1, words: 5, length: null, card_id: "second", title: "The quay", status: "revising" },
      { passage_index: 2, words: 2, length: null, card_id: null, title: null, status: null },
    ]);
    expect(book.chapters[0].not_in_text).toBe(2);
    expect(book.scene_status).toEqual({ planned: 1, drafted: 0, revising: 1, done: 1 });
  });

  it("counts unassigned cards and cards in other chapters apart", () => {
    const book = measureBook({
      acts: [],
      chapters: [entry(chapter("a", 1), "one"), entry(chapter("b", 1), "two")],
      scenes: [card("u", { chapter_id: null, status: "drafted" }), card("b1", { chapter_id: "b" }), card("b2", { chapter_id: "b", status: "done" })],
    });
    expect(book.unassigned).toBe(1);
    expect(book.chapters.map((c) => c.not_in_text)).toEqual([0, 2]);
    expect(book.scene_status).toEqual({ planned: 1, drafted: 1, revising: 0, done: 1 });
  });

  it("totals acts in order and statuses by chapters and words, from the chapters' own counts", () => {
    const acts: Act[] = [{ id: "two", project_id: "p", title: "Part Two", position: 1 }, { id: "one", project_id: "p", title: "Part One", position: 0 }];
    const book = measureBook({
      acts,
      chapters: [
        entry(chapter("a", 100, { act_id: "one", revision_status: "done" }), "short text"),
        entry(chapter("b", 300, { act_id: "one", revision_status: "revising" }), "x"),
        entry(chapter("c", 600, { act_id: "two", revision_status: "done" }), "y"),
        entry(chapter("d", 0), ""),
      ],
      scenes: [],
    });
    expect(book.words).toBe(1000);
    expect(book.acts).toEqual([{ id: "one", title: "Part One", words: 400 }, { id: "two", title: "Part Two", words: 600 }]);
    expect(book.status).toEqual({ drafting: { chapters: 1, words: 0 }, revising: { chapters: 1, words: 300 }, done: { chapters: 2, words: 700 } });
    expect(book.median_chapter).toBe(300);
    expect(book.marks_chapters).toBe(false);
    expect(book.chapters.every((c) => c.length === null)).toBe(true);
  });

  it("marks long and short chapters and scenes once the book is big enough", () => {
    const sizes = [100, 100, 100, 100, 250, 40];
    const chapters = sizes.map((n, i) => entry(chapter(`c${i}`, n), `${words(n / 2)}\n\n***\n\n${words(n / 2)}`));
    const book = measureBook({ acts: [], chapters, scenes: [] });
    expect(book.marks_chapters).toBe(true);
    expect(book.marks_scenes).toBe(true);
    expect(book.median_chapter).toBe(100);
    expect(book.chapters.map((c) => c.length)).toEqual([null, null, null, null, "long", "short"]);
    expect(book.median_scene).toBe(50);
    expect(book.chapters[4].scenes.map((s) => s.length)).toEqual(["long", "long"]);
    expect(book.chapters[5].scenes.map((s) => s.length)).toEqual(["short", "short"]);
  });
});

describe("points of view, locations and dialogue", () => {
  // Five chapters of one 10-word passage each, unless a chapter's text says otherwise.
  const book = (cards: SceneMeta[], texts: string[] = Array(5).fill(words(10))) => measureBook({
    acts: [],
    chapters: texts.map((t, i) => entry(chapter(`c${i}`, 10), t)),
    scenes: cards,
  });
  const at = (i: number, over: Partial<SceneMeta> = {}) =>
    card(`k${i}`, { chapter_id: `c${i}`, in_text: true, passage_index: 0, ...over });

  it("groups names ignoring case and spaces, spelled as on the most words", () => {
    const b = book([at(0, { pov: "mara " }), at(1, { pov: "Mara" }), at(2, { pov: "Mara" }), at(3, { pov: "Tom", location: "Harbour" })]);
    expect(b.pov.map((r) => [r.name, r.words, r.scenes])).toEqual([["Mara", 30, 3], ["Tom", 10, 1]]);
    expect(b.pov[0].chapters).toEqual(["c0", "c1", "c2"]);
    expect(b.carded_words).toBe(40);
    expect(b.no_pov_words).toBe(0);
    expect(b.no_location_words).toBe(30);
    expect(b.uncarded_words).toBe(10);
    expect(b.locations.map((r) => [r.name, r.words, r.absence])).toEqual([["Harbour", 10, null]]);
  });

  it("breaks a spelling tie by reading order, and counts cards not in the text", () => {
    const b = book([
      at(0, { pov: "MARA" }), at(1, { pov: "Mara" }),
      card("planned", { chapter_id: "c2", pov: "mara", status: "done" }),
      card("loose", { chapter_id: null, pov: "Wren", location: "Attic" }),
    ]);
    expect(b.pov.map((r) => [r.name, r.words, r.not_in_text])).toEqual([["MARA", 20, 1], ["Wren", 0, 1]]);
    expect(b.pov[1].absence).toBeNull();
    expect(b.pov[1].chapters).toEqual([]);
    expect(b.locations).toEqual([expect.objectContaining({ name: "Attic", not_in_text: 1, scenes: 0 })]);
  });

  it("finds the longest absence at the start, in the middle and at the end", () => {
    expect(book([at(3, { pov: "Mara" }), at(4, { pov: "Mara" })]).pov[0].absence)
      .toEqual({ words: 30, after_chapter: null, before_chapter: "c3" });
    expect(book([at(0, { pov: "Mara" }), at(4, { pov: "Mara" })]).pov[0].absence)
      .toEqual({ words: 30, after_chapter: "c0", before_chapter: "c4" });
    expect(book([at(0, { pov: "Mara" }), at(1, { pov: "Mara" })]).pov[0].absence)
      .toEqual({ words: 30, after_chapter: "c1", before_chapter: null });
  });

  it("counts dialogue per scene, chapter and book", () => {
    const b = book([], [`“Come here,” she said.\n\n***\n\nThe sea was grey.`, "No speech at all.", `"Run," he said.`, "", ""]);
    expect(b.chapters[0].scenes.map((s) => s.dialogue_words)).toEqual([2, 0]);
    expect(b.chapters.map((c) => c.dialogue_words)).toEqual([2, 0, 1, 0, 0]);
    expect(b.dialogue_words).toBe(3);
  });
});

describe("names that mean the same Story Guide entry", () => {
  const novel = (id: string, name: string, ...aliases: string[]) => ({ id, project_id: "p", kind: "character", name, aliases }) as unknown as BibleEntry;
  const series = (id: string, name: string, ...aliases: string[]) => ({ id, series_id: "s", kind: "character", name, aliases }) as unknown as SeriesEntry;
  const at = (i: number, over: Partial<SceneMeta>) => card(`k${i}`, { chapter_id: `c${i}`, in_text: true, passage_index: 0, ...over });
  const book = (cards: SceneMeta[], local: BibleEntry[] = [], shared: SeriesEntry[] = []) => measureBook({
    acts: [], chapters: [0, 1, 2, 3].map((i) => entry(chapter(`c${i}`, 10), words(10))), scenes: cards,
    resolve: nameResolver(guideIndex(local, shared)),
  });

  it("counts other names and case as one, under the entry's name", () => {
    const b = book([
      at(0, { pov: "Mara", characters: "Mara", location: "Harbour" }), at(1, { pov: "MARA HALE", characters: "mara hale" }),
      at(3, { pov: "the keeper", characters: "The Keeper", location: "The quay" }), card("plan", { pov: "Mara" }),
    ], [novel("m", "Mara Hale", "Mara", "The keeper"), novel("q", "The quay", "Harbour")]);
    expect(b.pov.map((r) => [r.name, r.entry_id, r.words, r.scenes, r.not_in_text])).toEqual([["Mara Hale", "m", 30, 3, 1]]);
    expect(b.pov[0].absence).toEqual({ words: 10, after_chapter: "c1", before_chapter: "c3" });
    expect(b.locations.map((r) => [r.name, r.entry_id, r.scenes])).toEqual([["The quay", "q", 2]]);
    expect(b.characters.map((c) => [c.name, c.entry_id, c.scenes.length, c.longest_gap?.words])).toEqual([["Mara Hale", "m", 3, 10]]);
    // The card keeps what was typed.
    expect(b.chapters[1].scenes[0].pov).toBe("MARA HALE");
  });

  it("counts a person once on a card that names them twice", () => {
    const b = book([at(0, { characters: "Mara, Tom, Mara Hale" })], [novel("m", "Mara Hale", "Mara")]);
    expect(b.characters.map((c) => [c.name, c.scenes.length])).toEqual([["Mara Hale", 1], ["Tom", 1]]);
  });

  it("finds series entries, and the novel's own entry first", () => {
    const cards = [at(0, { pov: "Mara" }), at(1, { pov: "Mara Hale" }), at(2, { pov: "Ivo" })];
    const shared = [series("sm", "Mara", "Mara Hale"), series("si", "Ivo Brandt", "Ivo")];
    expect(book(cards, [], shared).pov.map((r) => [r.name, r.entry_id, r.scenes])).toEqual([["Mara", "sm", 2], ["Ivo Brandt", "si", 1]]);
    // A novel entry takes "Mara"; the series entry keeps its other name, so there are two rows called Mara.
    expect(book(cards, [novel("nm", "Mara")], shared).pov.map((r) => [r.name, r.entry_id])).toEqual([["Mara", "nm"], ["Mara", "sm"], ["Ivo Brandt", "si"]]);
  });

  it("groups names with no entry by spelling, the same with an empty guide as with none", () => {
    const cards = [at(0, { pov: "mara ", characters: "Tom, tom" }), at(1, { pov: "Mara" }), at(2, { pov: "Mara Hale" })];
    const b = book(cards);
    expect(b.pov.map((r) => [r.name, r.entry_id, r.scenes])).toEqual([["mara", null, 2], ["Mara Hale", null, 1]]);
    expect(b.characters.map((c) => [c.name, c.entry_id])).toEqual([["Tom", null]]);
    expect(measureBook({ acts: [], chapters: [0, 1, 2, 3].map((i) => entry(chapter(`c${i}`, 10), words(10))), scenes: cards })).toEqual(b);
  });
});

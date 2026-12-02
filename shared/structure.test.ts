import { describe, expect, it } from "vitest";
import type { Act, ChapterMeta, SceneMeta } from "./types";
import { splitScenes } from "./scenes";
import { lengthMark, measureBook, median } from "./structure";

const chapter = (id: string, words: number, over: Partial<ChapterMeta> = {}): ChapterMeta => ({
  id, project_id: "p", title: `Chapter ${id}`, synopsis: "", position: 0, word_count: words, version: 1,
  updated_at: "", act_id: null, revision_status: "drafting", ...over,
});
const card = (id: string, over: Partial<SceneMeta> = {}): SceneMeta => ({
  id, project_id: "p", chapter_id: "a", title: `Card ${id}`, summary: "", pov: "", location: "", status: "planned",
  position: 0, in_text: false, word_count: 0, excerpt: "", passage_index: null, unconfirmed: false, unlinked_at: null,
  merged_into: null, story_time: "", story_duration: "", story_kind: null, story_at: null, story_precision: null,
  story_minutes: null, created_at: "", updated_at: "", ...over,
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
    expect(book.chapters[0].scenes).toEqual([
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

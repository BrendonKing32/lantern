import { describe, expect, it } from "vitest";
import { sceneColumns, threadLine, threadRows, withoutThread, type ThreadScene } from "./plotThreads";
import { splitScenes } from "./scenes";
import { measureBook } from "./structure";
import type { ChapterMeta, SceneMeta, ScenePlaceholder } from "./types";

it("names a card's threads in the novel's order, marks the resolved ones, and skips a thread it can't name", () => {
  const threads = [{ id: "a", name: "The debt" }, { id: "b", name: "Mara and Tom" }, { id: "c", name: "The storm" }];
  expect(threadLine(threads, [{ id: "b", resolves: true }, { id: "a", resolves: false }, { id: "gone", resolves: false }]))
    .toBe("The debt, Mara and Tom (resolved here)");
  expect(threadLine(threads, [])).toBe("");
  expect(threadLine([], [{ id: "a", resolves: true }])).toBe("");
});

describe("threadRows", () => {
  const chapters = [{ id: "one" }, { id: "two" }, { id: "three" }];
  let position = 0;
  /** A card tagged with threads by id; "debt!" resolves it. */
  const card = (id: string, chapter_id: string | null, tags: string[], over: Partial<ThreadScene> = {}): ThreadScene => ({
    id, chapter_id, in_text: false, passage_index: null, word_count: 0, position: position++,
    threads: tags.map((tag) => ({ id: tag.replace("!", ""), resolves: tag.endsWith("!") })), ...over,
  });
  const inText = (id: string, chapter: string, index: number, words: number, tags: string[]) =>
    card(id, chapter, tags, { in_text: true, passage_index: index, word_count: words });
  const passage = (chapter_id: string, passage_index: number, words: number): ScenePlaceholder => ({ chapter_id, passage_index, words, excerpt: "" });
  const debt = [{ id: "debt" }];

  it("counts the words of passages with no card, between scenes and after the last", () => {
    const scenes = [inText("c", "three", 0, 40, ["debt"]), inText("a", "one", 1, 20, ["debt"])];
    const passages = [passage("two", 0, 300), passage("one", 2, 7), passage("one", 0, 100), passage("three", 1, 9)];
    expect(threadRows(debt, scenes, passages, chapters)).toEqual([{
      id: "debt", resolved: false,
      places: [{ scene_id: "a", resolves: false, at: 100 }, { scene_id: "c", resolves: false, at: 427 }],
      longest_gap: { words: 307, next: "c" }, after_last: 9,
    }]);
  });

  it("puts planned cards after their chapter's text, and unassigned ones last, without measuring from them", () => {
    const scenes = [
      card("loose", null, ["debt!"], { position: 0 }),
      card("plan-2", "one", ["debt"], { position: 5 }), card("plan-1", "one", ["debt"], { position: 2 }),
      inText("later", "two", 0, 10, ["debt"]), inText("first", "one", 0, 50, ["debt"]), inText("untagged", "one", 1, 30, []),
    ];
    const [row] = threadRows(debt, scenes, [passage("three", 0, 5)], chapters);
    expect(row.places.map(({ scene_id, at }) => [scene_id, at])).toEqual([["first", 0], ["plan-1", null], ["plan-2", null], ["later", 80], ["loose", null]]);
    expect(row).toMatchObject({ resolved: true, longest_gap: { words: 30, next: "later" }, after_last: 5 });
  });

  it("measures nothing for a thread only on cards that aren't in the text", () => {
    expect(threadRows(debt, [card("a", "one", ["debt"]), card("b", null, ["debt"])], [passage("one", 0, 100)], chapters)[0])
      .toMatchObject({ resolved: false, longest_gap: null, after_last: null });
  });

  it("keeps two cards for one thread in a chapter, with no gap when they are side by side", () => {
    const side = [inText("a", "one", 0, 10, ["debt"]), inText("b", "one", 1, 20, ["debt!"])];
    expect(threadRows(debt, side, [], chapters)[0]).toEqual({
      id: "debt", resolved: true, longest_gap: null, after_last: 0,
      places: [{ scene_id: "a", resolves: false, at: 0 }, { scene_id: "b", resolves: true, at: 10 }],
    });
    const apart = [side[0], inText("b", "one", 2, 20, ["debt"])];
    expect(threadRows(debt, apart, [passage("one", 1, 6)], chapters)[0].longest_gap).toEqual({ words: 6, next: "b" });
  });

  it("gives a thread with no scenes an empty row, in the threads' order, and ignores a tag it doesn't know", () => {
    const rows = threadRows([{ id: "storm" }, { id: "debt" }], [inText("a", "one", 0, 10, ["debt", "gone"])], [], chapters);
    expect(rows.map((row) => row.id)).toEqual(["storm", "debt"]);
    expect(rows[0]).toEqual({ id: "storm", places: [], resolved: false, longest_gap: null, after_last: null });
  });

  it("leaves out cards of a chapter that isn't in the book", () => {
    const scenes = [inText("a", "deleted", 0, 10, ["debt"])];
    expect(sceneColumns(scenes, [passage("deleted", 1, 5)], chapters)).toEqual([]);
    expect(threadRows(debt, scenes, [], chapters)[0].places).toEqual([]);
  });

  it("measures gaps as Character appearances does", () => {
    const texts = ["One two three.\n\n***\n\nFour five.\n\n***\n\nSix.", "Seven eight nine ten.\n\n***\n\nEleven twelve."];
    const book = texts.map((text, i) => ({
      chapter: { id: chapters[i].id, title: `Chapter ${i + 1}`, word_count: 0, act_id: null, revision_status: "drafting" } as ChapterMeta,
      text, passages: splitScenes(text, `Chapter ${i + 1}`),
    }));
    const tagged = new Set(["one:0", "one:2", "two:1"]);
    const scenes: SceneMeta[] = [];
    const passages: ScenePlaceholder[] = [];
    for (const { chapter, passages: split } of book) {
      for (const p of split) {
        if (!tagged.has(`${chapter.id}:${p.index}`)) passages.push(passage(chapter.id, p.index, p.words));
        else scenes.push({ ...inText(`${chapter.id}:${p.index}`, chapter.id, p.index, p.words, ["debt"]), title: "", pov: "", location: "", status: "drafted", characters: "Mara" } as SceneMeta);
      }
    }
    const gap = measureBook({ acts: [], chapters: book, scenes }).characters[0].longest_gap!;
    expect(gap.words).toBe(4);
    expect(threadRows(debt, scenes, passages, chapters)[0].longest_gap)
      .toEqual({ words: gap.words, next: `${gap.next.chapter_id}:${gap.next.passage_index}` });
  });
});

it("drops a deleted thread's tags and leaves other cards as they were", () => {
  const cards = [{ id: "a", threads: [{ id: "debt", resolves: true }, { id: "storm", resolves: false }] }, { id: "b", threads: [] }];
  const kept = withoutThread(cards, "debt");
  expect(kept[0]).toEqual({ id: "a", threads: [{ id: "storm", resolves: false }] });
  expect(kept[1]).toBe(cards[1]);
});

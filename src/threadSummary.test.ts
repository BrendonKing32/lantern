import { describe, expect, it } from "vitest";
import type { ThreadRow } from "../shared/plotThreads";
import { deleteThreadConfirm, dotName, threadSummary } from "./threadSummary";

const scenes = new Map([
  ["a", { title: "The letter", chapter: 1 }], ["b", { title: "The ferry", chapter: 12 }],
  ["c", { title: "The wreck", chapter: 14 }], ["loose", { title: "Someday", chapter: null }],
]);
const row = (over: Partial<ThreadRow>): ThreadRow => ({ id: "t", places: [], resolved: false, longest_gap: null, after_last: null, ...over });
const at = (scene_id: string, words: number | null, resolves = false) => ({ scene_id, at: words, resolves });

describe("a thread's sentence", () => {
  it("gives its scenes, longest gap, and where it was last seen", () => {
    expect(threadSummary(row({
      places: [at("a", 0), at("b", 20_000), at("c", 30_000)], longest_gap: { words: 18_200, next: "b" }, after_last: 22_000,
    }), scenes)).toBe("3 scenes. Longest gap 18,200 words, before The ferry in chapter 12. Not resolved; last seen in chapter 14, 22,000 words before the end.");
  });

  it("says where it is resolved, and where it was last seen when that is another scene", () => {
    expect(threadSummary(row({ places: [at("c", 5, true)], resolved: true, after_last: 0 }), scenes))
      .toBe("1 scene. Resolved in chapter 14, at the end of the book.");
    expect(threadSummary(row({ places: [at("b", 5, true), at("c", 9)], resolved: true, after_last: 1 }), scenes))
      .toBe("2 scenes. Resolved in chapter 12; last seen in chapter 14, 1 word before the end.");
    expect(threadSummary(row({ places: [at("b", 5), at("loose", null, true)], resolved: true, after_last: 1 }), scenes))
      .toBe("2 scenes. Resolved in a scene that isn't in a chapter; last seen in chapter 12, 1 word before the end.");
  });

  it("measures nothing for planned scenes, and says so for a thread with none", () => {
    expect(threadSummary(row({ places: [at("a", null)] }), scenes)).toBe("1 scene. Not resolved; none of its scenes are in the text yet.");
    expect(threadSummary(row({}), scenes)).toBe("No scenes yet. Tick it on the scene cards that carry it.");
  });
});

it("names a dot by its thread, scene and chapter", () => {
  expect(dotName("The debt", { title: "The ferry", chapter: 4 }, { resolves: false, at: 0 })).toBe("The debt, in The ferry, chapter 4");
  expect(dotName("The debt", { title: "The ferry", chapter: 4 }, { resolves: true, at: null })).toBe("The debt, in The ferry, chapter 4, not in the text, resolved here");
  expect(dotName("The debt", { title: "Someday", chapter: null }, { resolves: false, at: null })).toBe("The debt, in Someday, not in a chapter");
});

it("says a deleted thread's cards stay", () => {
  expect(deleteThreadConfirm("The debt", 9)).toBe("Delete “The debt”? Its 9 scene cards stay, without this thread.");
  expect(deleteThreadConfirm("The debt", 1)).toBe("Delete “The debt”? Its scene card stays, without this thread.");
  expect(deleteThreadConfirm("The debt", 0)).toBe("Delete “The debt”? No scene cards carry it.");
});

import { describe, expect, it } from "vitest";
import { chapterPlaces, endsBeforeStart, entryNames, heldWords, holdsIn, holdsInPart, lineText, relationshipLines } from "./relationships";
import type { EntryRelationship } from "./types";

const names = entryNames([{ id: "m", name: "Mara" }, { id: "t", name: "Tom Hale" }, { id: "s", name: "The Sea" }]);
const rel = (id: string, from: string, to: string, label: string, back_label = "", owner: "novel" | "series" = "novel"): EntryRelationship =>
  ({ id, owner, from, to, label, back_label, from_chapter_id: null, until_chapter_id: null });
const shown = (entry: string, list: EntryRelationship[]) => relationshipLines(entry, list, names).map(lineText);

describe("relationshipLines", () => {
  it("reads from either end, with the second label or without one", () => {
    const list = [rel("1", "m", "t", "sister of", "brother of"), rel("2", "m", "t", "employer of")];
    expect(shown("m", list)).toEqual(["sister of Tom Hale", "employer of Tom Hale"]);
    expect(shown("t", list)).toEqual(["brother of Mara", "Mara: employer of Tom Hale"]);
    expect(shown("s", list)).toEqual([]);
    expect(relationshipLines("t", list, names)[1]).toMatchObject({ other: { id: "m", name: "Mara" }, before: "", after: ": employer of Tom Hale" });
  });

  it("puts the series' after the novel's own, and leaves out one whose other end is gone", () => {
    const list = [rel("1", "m", "t", "sister of", "", "series"), rel("2", "m", "gone", "owner of"), rel("3", "gone", "m", "near"), rel("4", "s", "m", "calls")];
    expect(relationshipLines("m", list, names).map((l) => l.relationship.id)).toEqual(["4", "1"]);
    expect(shown("gone", list)).toEqual([]);
  });
});

describe("the chapters a relationship holds in", () => {
  const chapters = chapterPlaces([{ id: "a", title: "Arrival" }, { id: "b", title: "Chapter 2" }, { id: "c", title: " The wedding " }]);
  const held = (from_chapter_id: string | null, until_chapter_id: string | null) => ({ from_chapter_id, until_chapter_id });
  const holds = (from: string | null, until: string | null) => ["a", "b", "c"].filter((id) => holdsIn(held(from, until), id, chapters)).join("");

  it("includes both ends, and has no limit on a side with no chapter or a deleted one", () => {
    expect(holds(null, null)).toBe("abc");
    expect(holds("b", null)).toBe("bc");
    expect(holds(null, "b")).toBe("ab");
    expect(holds("b", "b")).toBe("b");
    expect(holds("gone", "a")).toBe("a");
    expect(holds("c", "gone")).toBe("c");
    expect(holdsIn(held("b", "b"), "elsewhere", chapters)).toBe(true);
    expect(holdsIn({}, "a", chapters)).toBe(true);
  });

  it("always holds while its chapters are the other way round", () => {
    expect(endsBeforeStart(held("c", "a"), chapters)).toBe(true);
    expect(holds("c", "a")).toBe("abc");
    for (const [from, until] of [["a", "c"], ["a", "a"], ["c", "gone"], ["c", null], [null, "a"]] as const) expect(endsBeforeStart(held(from, until), chapters)).toBe(false);
  });

  it("is in only part of the book when a side has a chapter that counts", () => {
    for (const [from, until] of [["a", null], [null, "c"], ["b", "b"], ["gone", "a"]] as const) expect(holdsInPart(held(from, until), chapters)).toBe(true);
    for (const [from, until] of [[null, null], ["gone", null], ["c", "a"]] as const) expect(holdsInPart(held(from, until), chapters)).toBe(false);
  });

  it("is said after the words, from either end", () => {
    expect(heldWords(held(null, null), chapters)).toBe("");
    expect(heldWords({}, chapters)).toBe("");
    expect(heldWords(held("c", null), chapters)).toBe(", from chapter 3, The wedding");
    expect(heldWords(held("a", "b"), chapters)).toBe(", from chapter 1, Arrival, until chapter 2");
    expect(heldWords(held("gone", "gone"), chapters)).toBe(", from a deleted chapter, until a deleted chapter");
    const list = [{ ...rel("1", "m", "t", "married to"), ...held("c", null) }];
    expect(relationshipLines("m", list, names, chapters).map(lineText)).toEqual(["married to Tom Hale, from chapter 3, The wedding"]);
    expect(relationshipLines("t", list, names, chapters).map(lineText)).toEqual(["Mara: married to Tom Hale, from chapter 3, The wedding"]);
    expect(shown("m", list)).toEqual(["married to Tom Hale"]);
  });
});

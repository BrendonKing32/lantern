import { describe, expect, it } from "vitest";
import type { ProjectSummary, Series } from "../shared/types";
import { groupShelf, nudge, nudgeBook } from "./series";

const book = (id: string, archived = false): ProjectSummary => ({
  id, title: id, created_at: "", updated_at: "", archived_at: archived ? "2026" : null, chapter_count: 1, word_count: 0,
});
const saga = (id: string, project_ids: string[]): Series => ({ id, title: id, position: 0, created_at: "", updated_at: "", project_ids });

describe("grouping the shelf by series", () => {
  it("lists series books in book order and keeps other novels in shelf order", () => {
    const shelf = [book("d"), book("a"), book("b", true), book("c")];
    const { groups, standalone, placeOf } = groupShelf(shelf, [saga("s", ["c", "b", "a"]), saga("empty", [])]);
    expect(groups[0].books.map((p) => p.id)).toEqual(["c", "a"]);
    expect(groups[0].archived).toBe(1);
    expect(groups[1].books).toEqual([]);
    expect(standalone.map((p) => p.id)).toEqual(["d"]);
    // Archived novels keep their number in the series.
    expect(placeOf.get("a")?.number).toBe(3);
    expect(placeOf.get("b")?.series.id).toBe("s");
  });

  it("ignores series members the shelf doesn't have", () => {
    const { groups } = groupShelf([book("a")], [saga("s", ["gone", "a"])]);
    expect(groups[0].books.map((p) => p.id)).toEqual(["a"]);
  });
});

describe("moving within a list", () => {
  it("swaps with a neighbour and stops at the ends", () => {
    expect(nudge(["a", "b", "c"], "b", -1)).toEqual(["b", "a", "c"]);
    expect(nudge(["a", "b", "c"], "c", 1)).toEqual(["a", "b", "c"]);
    expect(nudge(["a", "b", "c"], "a", -1)).toEqual(["a", "b", "c"]);
  });

  it("steps a shown book past hidden archived ones", () => {
    // b is archived and hidden: moving c earlier swaps it with a and leaves b in place.
    expect(nudgeBook(["a", "b", "c"], ["a", "c"], "c", -1)).toEqual(["c", "b", "a"]);
    expect(nudgeBook(["a", "b", "c"], ["a", "c"], "a", -1)).toEqual(["a", "b", "c"]);
  });
});

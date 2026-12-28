import { describe, expect, it } from "vitest";
import { entryNames, lineText, relationshipLines } from "./relationships";
import type { EntryRelationship } from "./types";

const names = entryNames([{ id: "m", name: "Mara" }, { id: "t", name: "Tom Hale" }, { id: "s", name: "The Sea" }]);
const rel = (id: string, from: string, to: string, label: string, back_label = "", owner: "novel" | "series" = "novel"): EntryRelationship =>
  ({ id, owner, from, to, label, back_label });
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

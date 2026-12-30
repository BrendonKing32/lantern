import { describe, expect, it } from "vitest";
import type { BibleEntry, BibleKind, GuideEntry, SeriesEntry } from "../shared/types";
import { guideIndex } from "../shared/wikilinks";
import { canBeEntry, MAX_SUGGESTIONS, nameAt, putName, suggestNames } from "./nameSuggestions";

const entry = (name: string, kind: BibleKind = "character", aliases: string[] = []) => ({ id: name, project_id: "p", name, kind, aliases }) as unknown as BibleEntry;
const shared = (id: string, name: string, aliases: string[] = []) => ({ id, series_id: "s", name, kind: "character", aliases }) as unknown as SeriesEntry;
const local = [entry("Harbour", "place"), entry("Mara Hale", "character", ["Mara", "The keeper"]), entry("Marrow", "thing"), entry("Old Tamar"), entry("Hale, Tom", "character", ["Tom"])];

const names = (value: string, over: { many?: boolean; first?: BibleKind; caret?: number; local?: BibleEntry[]; series?: SeriesEntry[] } = {}) => {
  const own = over.local ?? local;
  const series = over.series ?? [];
  return suggestNames({
    entries: [...own, ...series] as GuideEntry[], index: guideIndex(own, series), value,
    caret: over.caret ?? value.length, many: over.many ?? false, first: over.first ?? "character",
  }).map((s) => s.name);
};

describe("nameAt and putName", () => {
  it("takes the name between the commas around the caret", () => {
    expect(nameAt("Mara, To, Wren", 8, true)).toEqual({ from: 5, to: 8, typed: "To" });
    expect(nameAt("Mara, To", 0, true)).toEqual({ from: 0, to: 4, typed: "Mara" });
    expect(nameAt("Mara,", 5, true)).toEqual({ from: 5, to: 5, typed: "" });
    expect(nameAt("Hale, Tom", 9, false)).toEqual({ from: 0, to: 9, typed: "Hale, Tom" });
  });

  it("replaces only that name and leaves the caret after it", () => {
    expect(putName("Mara,To, Wren", nameAt("Mara,To, Wren", 7, true), "Tom")).toEqual({ value: "Mara, Tom, Wren", caret: 9 });
    expect(putName("ma", nameAt("ma", 2, true), "Mara Hale")).toEqual({ value: "Mara Hale", caret: 9 });
  });
});

describe("suggestNames", () => {
  it("matches any name an entry has at the start of a word, ignoring case", () => {
    expect(names("keep")).toEqual(["Mara Hale"]);
    expect(names("TAM")).toEqual(["Old Tamar"]);
    expect(names("ara")).toEqual([]);
  });

  it("puts the kind the field is for first", () => {
    expect(names("mar")).toEqual(["Mara Hale", "Marrow"]);
    expect(names("ha")).toEqual(["Hale, Tom", "Mara Hale", "Harbour"]);
    expect(names("ha", { first: "place" })[0]).toBe("Harbour");
  });

  it("in Characters, uses a name without a comma, and leaves out an entry with none or one already there", () => {
    expect(names("ha", { many: true })).toEqual(["Tom", "Mara Hale", "Harbour"]);
    expect(names("x", { many: true, local: [entry("X, Y")] })).toEqual([]);
    expect(names("mara, ha", { many: true })).toEqual(["Tom", "Harbour"]);
  });

  it("offers nothing when the name is already the one typed, and everything when nothing is", () => {
    expect(names("Mara Hale")).toEqual([]);
    expect(names("Mara")).toEqual(["Mara Hale"]);
    expect(names("")).toHaveLength(5);
    expect(names("", { local: Array.from({ length: 20 }, (_, i) => entry(`N${i}`)) })).toHaveLength(MAX_SUGGESTIONS);
  });

  it("offers a series entry by a name that still reaches it", () => {
    const series = [shared("s1", "Mara", ["Mara Venn"]), shared("s2", "Tom")];
    // The novel's entries have taken "Mara" and "Tom".
    expect(names("mara", { series })).toEqual(["Mara Hale", "Mara Venn"]);
    expect(names("tom", { series })).toEqual(["Hale, Tom"]);
  });
});

it("doesn't offer to make an entry whose name the guide would change", () => {
  expect(canBeEntry("Tom")).toBe(true);
  for (const name of ["Tom [ghost]", "a|b", "x".repeat(121)]) expect(canBeEntry(name)).toBe(false);
});

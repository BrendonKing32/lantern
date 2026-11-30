import { describe, expect, it } from "vitest";
import type { BibleEntry } from "./types";
import { entriesMentioned, entryIndex, findLinks, linkKey, stripLinks } from "./wikilinks";

const entries: BibleEntry[] = [
  { id: "mara", project_id: "p", kind: "character", name: "Mara", aliases: ["The Wolf"], body: "", created_at: "", updated_at: "" },
  { id: "city", project_id: "p", kind: "place", name: "Grey City", aliases: [], body: "", created_at: "", updated_at: "" },
];

describe("wikilinks", () => {
  it("finds shown and bare links with offsets", () => {
    expect(findLinks("Before [[Mara|her]] and [[Grey City]].")).toEqual([
      { name: "Mara", shown: "her", from: 7, to: 19 },
      { name: "Grey City", shown: "Grey City", from: 24, to: 37 },
    ]);
  });

  it("strips link markup to shown text", () => {
    expect(stripLinks("[[Mara|her]] met [[Grey City]].")).toBe("her met Grey City.");
  });

  it("indexes names and aliases case-insensitively", () => {
    const index = entryIndex(entries);
    expect(linkKey("  The Wolf  ")).toBe("the wolf");
    expect(index.get("mara")).toBe(entries[0]);
    expect(index.get("the wolf")).toBe(entries[0]);
  });

  it("finds names and aliases in running text in first-mention order", () => {
    expect(entriesMentioned("The Wolf entered Grey City, then Mara followed.", entries).map((e) => e.id))
      .toEqual(["mara", "city"]);
  });
});

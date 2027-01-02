import { describe, expect, it } from "vitest";
import type { BibleEntry, SeriesEntry } from "./types";
import { entriesMentioned, entryIndex, findLinks, guideIndex, hiddenSeriesEntries, isSeriesEntry, linkIndex, linkKey, overlapsLink, stripLinks } from "./wikilinks";

const entries: BibleEntry[] = [
  { id: "mara", project_id: "p", kind: "character", name: "Mara", aliases: ["The Wolf"], body: "", born: "", created_at: "", updated_at: "" },
  { id: "city", project_id: "p", kind: "place", name: "Grey City", aliases: [], body: "", born: "", created_at: "", updated_at: "" },
];

describe("wikilinks", () => {
  it("finds shown and bare links with offsets", () => {
    expect(findLinks("Before [[Mara|her]] and [[Grey City]].")).toEqual([
      { name: "Mara", shown: "her", from: 7, to: 19 },
      { name: "Grey City", shown: "Grey City", from: 24, to: 37 },
    ]);
  });

  it("finds overlaps with links at every span, including adjacent and empty spans", () => {
    const text = "a [[Mara|her]][[Grey City]] b";
    const links = findLinks(text);
    for (let from = 0; from <= text.length; from++) {
      for (let to = from; to <= text.length; to++) {
        expect(overlapsLink(links, from, to)).toBe(
          links.some((link) => from < link.to && to > link.from),
        );
      }
    }
    expect(overlapsLink([], 0, text.length)).toBe(false);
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

describe("series guide lookup", () => {
  const novel = (id: string, name: string, aliases: string[] = []): BibleEntry =>
    ({ id, project_id: "p", kind: "character", name, aliases, body: "", born: "", created_at: "", updated_at: "" });
  const shared = (id: string, name: string, aliases: string[] = []): SeriesEntry =>
    ({ id, series_id: "s", kind: "character", name, aliases, body: "", born: "", created_at: "", updated_at: "" });

  it("looks in the novel's own entries first, then the series'", () => {
    const local = [novel("n-mara", "Mara", ["Captain"])];
    const series = [shared("s-mara", "mara"), shared("s-tobin", "Tobin", ["The Smith", "captain"]), shared("s-harbour", "Harbour")];
    const index = guideIndex(local, series);
    // The novel's entry hides the series one of the same name, by name or alias, ignoring case.
    expect(index.get("mara")?.id).toBe("n-mara");
    expect(index.get("captain")?.id).toBe("n-mara");
    // Everything else falls through to the series.
    expect(index.get("tobin")?.id).toBe("s-tobin");
    expect(index.get("the smith")?.id).toBe("s-tobin");
    expect(index.get("harbour")?.id).toBe("s-harbour");
    expect(index.get("nobody")).toBeUndefined();
    // Nothing was merged into either entry.
    expect(local[0].aliases).toEqual(["Captain"]);
    expect(series[1].aliases).toEqual(["The Smith", "captain"]);

    expect(hiddenSeriesEntries(local, series)).toEqual(new Set(["s-mara"]));
    // One mixed list resolves the same way, whatever its order.
    expect([...linkIndex([...series, ...local])]).toEqual([...index]);
    expect(isSeriesEntry(series[0])).toBe(true);
    expect(isSeriesEntry(local[0])).toBe(false);
  });

  it("is the novel's own guide alone when the novel is in no series", () => {
    expect([...guideIndex(entries, [])]).toEqual([...entryIndex(entries)]);
  });
});

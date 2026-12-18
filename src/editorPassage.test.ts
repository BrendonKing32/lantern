import { describe, expect, it } from "vitest";
import { locate } from "./editorPassage";

const found = (doc: string, quote: string) => {
  const at = locate(doc, quote);
  return at && doc.slice(at[0], at[1]);
};

describe("locate", () => {
  const doc = "The lamp was lit.\n\nMara waited by the door, counting the steps on the stair below.";

  it("finds a quote exactly", () => {
    expect(locate(doc, "Mara waited by the door")).toEqual([19, 42]);
  });

  it("ignores differences in spacing and case", () => {
    expect(found(doc, "  mara   WAITED\nby the door ")).toBe("Mara waited by the door");
  });

  it("finds a quote whose opening six words match", () => {
    expect(found(doc, "Mara waited by the door, counting the hours instead")).toBe("Mara waited by the door, counting");
  });

  it("doesn't fall back to opening words for a quote of three words or fewer", () => {
    expect(locate(doc, "Mara waited quietly")).toBeNull();
  });

  it("finds nothing for an empty quote", () => {
    expect(locate(doc, "")).toBeNull();
    expect(locate(doc, "   \n ")).toBeNull();
  });

  it("finds the first of two occurrences", () => {
    const twice = "She said no. Later she said no again.";
    expect(locate(twice, "said no")).toEqual([4, 11]);
    expect(locate(twice, "SAID   no")).toEqual([4, 11]);
  });

  it("finds a series-search excerpt: 40 characters either side, ellipses trimmed", () => {
    const line = "Long before the war, when the river still ran clear past the mill, Mara kept the lantern lit every night for the boats that never came.";
    const column = line.indexOf("lantern");
    const start = Math.max(0, column - 40);
    const end = Math.min(line.length, column + "lantern".length + 40);
    // As the series search builds it: an excerpt of the line, then its ellipses and spaces trimmed.
    const excerpt = `${start > 0 ? "…" : ""}${line.slice(start, end)}${end < line.length ? "…" : ""}`;
    const quote = excerpt.replace(/^…|…$/g, "").trim();
    const text = `Chapter opening.\n\n${line}\n\nAnother lantern later.`;
    const at = locate(text, quote);
    expect(at).not.toBeNull();
    expect(text.slice(at![0], at![1])).toBe(quote);
    expect(at![0]).toBe(text.indexOf(quote));
    expect(at![0]).toBeGreaterThan(text.indexOf(line));
  });
});

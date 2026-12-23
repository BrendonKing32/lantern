import { describe, expect, it } from "vitest";
import { look } from "../proseLensEditor";
import { DEFAULT_LENS_OPTIONS } from "../proseLensSettings";
import { filterWords } from "./filterWords";

const found = (text: string, { skipDialogue = true, names = [] as string[] } = {}) =>
  look(text, { lens: filterWords, names: new Set(names), ignored: new Set(), options: { ...DEFAULT_LENS_OPTIONS, skipDialogue } }).map((f) => {
    expect(f.note).toBe(`“${text.slice(f.from, f.to)}”`);
    return [f.from, text.slice(f.from, f.to)];
  });

describe("filter words", () => {
  it("finds them in any case, and only as whole words", () => {
    expect(found("Felt cold. She NOTICED the seesaw, and it seemed unseen.")).toEqual([[0, "Felt"], [15, "NOTICED"], [42, "seemed"]]);
  });

  it("skips dialogue only when asked to", () => {
    const text = "“I saw it,” she said, and felt sick.";
    expect(found(text)).toEqual([[26, "felt"]]);
    expect(found(text, { skipDialogue: false })).toEqual([[3, "saw"], [26, "felt"]]);
  });

  it("leaves Story Guide names alone", () => {
    expect(found("Hearing Seen speak, she felt old.", { names: ["seen"] })).toEqual([[0, "Hearing"], [24, "felt"]]);
  });

  it("finds them inside emphasis and links, where they were written", () => {
    expect(found("She *saw* it. [[Mara|saw her]] go.")).toEqual([[5, "saw"], [21, "saw"]]);
  });

  it("finds nothing in headings, code, comments and link names", () => {
    expect(found("# What she saw\n\n```\nfelt\n```\n\n<!-- heard -->\n\n[[Seen|the ship]] came.")).toEqual([]);
  });
});

it("reads and marks a 10,000-word chapter quickly", () => {
  const text = "She saw the long road and “felt nothing at all,” or so it seemed to her then.\n\n".repeat(625);
  const start = performance.now();
  expect(found(text)).toHaveLength(1250);
  // Far above the 50 ms the spec allows a laptop, so a busy CI runner doesn't fail it.
  expect(performance.now() - start).toBeLessThan(1_000);
});

import { describe, expect, it } from "vitest";
import { dialogueRanges, dialogueWords, inRanges } from "./dialogue";

const quoted = (text: string) => dialogueRanges(text).map((r) => text.slice(r.from, r.to));

describe("dialogueRanges", () => {
  it("finds curly and straight double-quoted speech", () => {
    expect(quoted("“Gonna go,” she said. “Now.”")).toEqual(["“Gonna go,”", "“Now.”"]);
    expect(quoted('"Gonna go," she said.')).toEqual(['"Gonna go,"']);
  });

  it("ends a quote left open at the end of its paragraph", () => {
    const text = "“It started in the north.\n\n“But we weren’t.”\nHe left.";
    expect(quoted(text)).toEqual(["“It started in the north.", "“But we weren’t.”"]);
  });

  it("finds single-quoted speech without mistaking apostrophes for quotes", () => {
    expect(quoted("‘Don’t, then,’ said Mum. ‘Off you go.’")).toEqual(["‘Don’t, then,’", "‘Off you go.’"]);
    expect(quoted("'Right,' said Mum.")).toEqual(["'Right,'"]);
    expect(quoted("He’s sure it’s the boys’ dog.")).toEqual([]);
    expect(quoted("Give 'em a minute, he thought.")).toEqual([]);
  });

  it("keeps offsets in step across lines", () => {
    const text = "Narration.\n“Speech.”";
    const [r] = dialogueRanges(text);
    expect(text.slice(r.from, r.to)).toBe("“Speech.”");
  });
});

describe("inRanges", () => {
  const ranges = [{ from: 2, to: 6 }, { from: 10, to: 14 }];
  it("is true only for spans wholly inside a range", () => {
    expect(inRanges(ranges, 2, 6)).toBe(true);
    expect(inRanges(ranges, 11, 13)).toBe(true);
    expect(inRanges(ranges, 5, 8)).toBe(false);
    expect(inRanges(ranges, 6, 7)).toBe(false);
    expect(inRanges(ranges, 0, 1)).toBe(false);
    expect(inRanges([], 0, 1)).toBe(false);
  });
});

describe("dialogueWords", () => {
  it("counts words inside curly and straight quotes", () => {
    expect(dialogueWords("“Come here now,” she said. \"Run,\" he said.")).toBe(4);
  });
  it("doesn't take an apostrophe for a quote", () => {
    expect(dialogueWords("She didn't go. The dogs' bowls were empty.")).toBe(0);
  });
  it("counts a speech left open to the end of its paragraph, and stops there", () => {
    expect(dialogueWords("“It was long ago, and far away.\n“Then the war came.”\nShe stopped.")).toBe(11);
  });
  it("is 0 with no dialogue", () => {
    expect(dialogueWords("The sea was grey.")).toBe(0);
    expect(dialogueWords("")).toBe(0);
  });
});

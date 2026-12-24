import { describe, expect, it } from "vitest";
import { look } from "../proseLensEditor";
import { DEFAULT_LENS_OPTIONS } from "../proseLensSettings";
import { rhythm } from "./rhythm";

const find = (text: string, skipDialogue = true) =>
  look(text, { lens: rhythm, names: new Set(), ignored: new Set(), options: { ...DEFAULT_LENS_OPTIONS, skipDialogue } });
const tints = (...args: Parameters<typeof find>) => find(...args).filter((f) => !f.stop).map((f) => f.mark);
const runs = (...args: Parameters<typeof find>) => find(...args).filter((f) => f.stop).map((f) => f.note);
/** Sentences of these lengths, in one paragraph. */
const paragraph = (...lengths: number[]) => lengths.map((n) => `${["She", ...Array(n - 1).fill("ran")].join(" ")}.`).join(" ");

describe("rhythm tints", () => {
  it("change at 8 and 9 words, and at 20 and 21", () => {
    expect(tints(paragraph(1, 8, 9, 20, 21))).toEqual(["short", "short", "medium", "medium", "long"]);
  });

  it("cover each sentence once, and Next passes over them", () => {
    const text = "Mr. Hale came in. He sat.\n\n# Later\n\nThen he slept.";
    expect(find(text).map((f) => [text.slice(f.from, f.to), f.stop])).toEqual([
      ["Mr. Hale came in.", false], ["He sat.", false], ["Then he slept.", false],
    ]);
  });

  it("take a sentence over 400 characters as one", () => {
    expect(tints(`She walked${", and walked".repeat(50)}.`)).toEqual(["long"]);
  });

  it("count the words a reader sees", () => {
    // The link is one word, and the comment isn't there: eight words, then nine.
    expect(tints("They gave [[Mara Hale|her]] <!-- a new coat --> the *old* one that day.")).toEqual(["short"]);
    expect(tints("They gave [[Mara Hale|her]] <!-- a new coat --> the *old* one late that day.")).toEqual(["medium"]);
  });
});

describe("rhythm runs", () => {
  it("need four sentences", () => {
    expect(runs(paragraph(5, 5, 5))).toEqual([]);
    expect(runs(paragraph(5, 5, 5, 5))).toEqual(["4 sentences of 5 words"]);
    expect(runs(paragraph(1, 1, 1, 1))).toEqual(["4 sentences of 1 word"]);
  });

  it("allow a spread of three words, not four", () => {
    expect(runs(paragraph(10, 13, 11, 12, 10))).toEqual(["5 sentences of 10 to 13 words"]);
    expect(runs(paragraph(10, 14, 11, 12))).toEqual([]);
  });

  it("are taken from the start, with no sentence in two", () => {
    expect(runs(paragraph(5, 6, 7, 8, 9, 10, 11, 12))).toEqual(["4 sentences of 5 to 8 words", "4 sentences of 9 to 12 words"]);
    // The first sentence is no part of one, but the next four are.
    const text = paragraph(20, 5, 5, 5, 5);
    const run = find(text).find((f) => f.stop)!;
    expect(text.slice(run.from, run.to)).toBe(paragraph(5, 5, 5, 5));
  });

  it("stop at the end of a paragraph", () => {
    expect(runs(`${paragraph(5, 5)}\n\n${paragraph(5, 5)}`)).toEqual([]);
  });

  it("stop at speech that is skipped, which isn't tinted", () => {
    const text = "She ran on. He ran on. *“You ran on.”* She ran on. He ran on.";
    expect(runs(text)).toEqual([]);
    expect(tints(text)).toHaveLength(4);
    expect(runs(text, false)).toEqual(["5 sentences of 3 words"]);
    expect(tints(text, false)).toHaveLength(5);
  });

  it("count a sentence that is part speech whole", () => {
    expect(tints("“Come with me,” she said, and took his cold hand.")).toEqual(["medium"]);
  });
});

it("gives its findings in order, and reads a 10,000-word chapter quickly", () => {
  const text = "She crossed the road and went in. He sat down to wait there. It was cold and very dark. Nobody came to the old door.\n\n".repeat(400);
  const start = performance.now();
  const found = find(text);
  // Far above the 50 ms the spec allows a laptop, so a busy CI runner doesn't fail it.
  expect(performance.now() - start).toBeLessThan(1_000);
  expect(found.filter((f) => f.stop)).toHaveLength(400);
  expect(found.every((f, i) => i === 0 || found[i - 1].from <= f.from)).toBe(true);
});

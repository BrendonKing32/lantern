import { describe, expect, it } from "vitest";
import { look } from "../proseLensEditor";
import { DEFAULT_LENS_OPTIONS } from "../proseLensSettings";
import { adverbs } from "./adverbs";
import { echoes } from "./echoes";
import { filterWords } from "./filterWords";
import type { Lens } from "./types";

const found = (text: string, { lens = adverbs as Lens, skipDialogue = true, names = [] as string[], ignored = [] as string[] } = {}) =>
  look(text, { lens, names: new Set(names), ignored: new Set(ignored), options: { ...DEFAULT_LENS_OPTIONS, skipDialogue } })
    .map((f) => text.slice(f.from, f.to));

describe("adverbs", () => {
  it("marks -ly adverbs in any case, but not the words that only look like them", () => {
    expect(found("Slowly, the only friendly family replied *quietly* in early July.")).toEqual(["Slowly", "quietly"]);
    expect(found("The fly was sly. A ghostly, lonely, silly assembly.")).toEqual([]);
  });

  it("skips dialogue only when asked to, and leaves a closing quote out of the mark", () => {
    const text = "‘Go quietly’ she said softly.";
    expect(found(text)).toEqual(["softly"]);
    expect(found(text, { skipDialogue: false })).toEqual(["quietly", "softly"]);
  });

  it("leaves names and dictionary words alone", () => {
    expect(found("Emily walked slowly.", { names: ["emily"] })).toEqual(["slowly"]);
  });

  it("leaves ignored words alone", () => {
    expect(found("Slowly, softly, slowly.", { ignored: ["slowly"] })).toEqual(["softly"]);
  });
});

it("ignores a word in all its forms for Echoes, and only as written for Filter words", () => {
  const text = "She looked and felt, looking on, feeling it.";
  const ignored = ["looked", "felt"];
  expect(found(text, { lens: echoes })).toEqual(["looked", "looking"]);
  expect(found(text, { lens: echoes, ignored })).toEqual([]);
  expect(found(text, { lens: filterWords })).toEqual(["felt", "feeling"]);
  expect(found(text, { lens: filterWords, ignored })).toEqual(["feeling"]);
});

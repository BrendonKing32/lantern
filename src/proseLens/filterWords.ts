import { inRanges } from "../../shared/dialogue";
import { wordsIn } from "./readable";
import type { Lens } from "./types";

/**
 * Verbs that put a character between the reader and the scene. *Look*, *sound*, *know* and *think*
 * are left out: they do other work too often to be worth stopping at.
 */
const FILTER_WORDS = new Set(
  `saw see sees seeing seen watched watches watching heard hear hears hearing felt feel feels feeling
  noticed notices noticing realized realizes realizing realised realises realising
  wondered wonders wondering decided decides deciding seemed seems seeming
  appeared appears appearing remembered remembers remembering`.split(/\s+/),
);

export const filterWords: Lens = {
  id: "filter",
  label: "Filter words",
  options: ["skipDialogue"],
  find: ({ readable, dialogue, names, ignored, options }) =>
    wordsIn(readable)
      .filter((w) => FILTER_WORDS.has(w.plain) && !names.has(w.plain) && !ignored.has(w.plain))
      .filter((w) => !options.skipDialogue || !inRanges(dialogue, w.from, w.to))
      .map((w) => ({ from: w.from, to: w.to, note: `“${w.text}”`, mark: "word", stop: true, word: w.plain })),
};

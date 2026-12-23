import { inRanges } from "../../shared/dialogue";
import { wordsIn } from "./readable";
import type { Lens } from "./types";

/** Words ending in -ly that aren't adverbs of manner. */
const NOT_ADVERBS = new Set(
  `only early family reply belly bully jelly ally rally apply supply imply comply multiply assembly anomaly
  butterfly italy july friendly lonely lovely lively likely unlikely deadly elderly orderly costly cowardly
  ghostly homely leisurely melancholy silly ugly holy chilly hilly curly woolly daily weekly monthly yearly`.split(/\s+/),
);

export const adverbs: Lens = {
  id: "adverbs",
  label: "Adverbs",
  options: ["skipDialogue"],
  skipsDictionary: true,
  find: ({ readable, dialogue, names, ignored, options }) =>
    wordsIn(readable)
      .filter((w) => w.plain.length >= 5 && w.plain.endsWith("ly") && !NOT_ADVERBS.has(w.plain))
      .filter((w) => !names.has(w.plain) && !ignored.has(w.plain))
      .filter((w) => !options.skipDialogue || !inRanges(dialogue, w.from, w.to))
      .map((w) => ({ from: w.from, to: w.to, note: `“${w.text}”`, mark: "word", stop: true, word: w.plain })),
};

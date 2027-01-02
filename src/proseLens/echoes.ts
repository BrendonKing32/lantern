import { inRanges } from "../../shared/dialogue";
import { overlapsLink } from "../../shared/wikilinks";
import { isCommon } from "./commonWords";
import { chapterWords, sectionStarts } from "./readable";
import type { Finding, Lens } from "./types";

const hasVowel = (stem: string) => /[aeiouy]/.test(stem);
const without = (word: string, ending: string) => {
  const stem = word.slice(0, -ending.length);
  return word.endsWith(ending) && stem.length >= 3 && hasVowel(stem) ? stem : word;
};

/**
 * What a lowercased word is compared by, so *look*, *looked* and *looking* match. Never shown.
 *
 * -ly is tried again after -ing, and a doubled last letter goes whether or not an ending did. Without
 * those, *supplying* wouldn't match *supply*, nor *falling* match *fall*.
 */
export function echoKey(word: string): string {
  let key = word.replace(/'s$/, "").replace(/ie[sd]$/, "y");
  key = without(key, "ly");
  if (/(?:ss|x|z|ch|sh)es$/.test(key)) key = key.slice(0, -2);
  else if (/[^sui]s$/.test(key)) key = key.slice(0, -1);
  // The -ed of *speed* isn't an ending.
  const stem = without(key, "ing");
  key = stem !== key || key.endsWith("eed") ? stem : without(key, "ed");
  return without(key, "ly")
    .replace(/([^aeiou])\1$/, "$1")
    .replace(/e$/, "")
    .replace(/i$/, "y");
}

interface Use {
  from: number;
  to: number;
  text: string;
  plain: string;
  /** How many words separate it from the use before, and the one after. */
  before: number;
  after: number;
}

const words = (n: number) => `${n} ${n === 1 ? "word" : "words"}`;

function note({ text, before, after }: Use): string {
  if (Math.min(before, after) === 0) return `“${text}”, twice running`;
  return before <= after ? `“${text}”, ${words(before)} after the last` : `“${text}”, again in ${words(after)}`;
}

export const echoes: Lens = {
  id: "echoes",
  label: "Echoes",
  options: ["skipDialogue", "echoDistance"],
  ownList: "adds",
  find: ({ text, readable, dialogue, links, names, ignored, options }) => {
    const ignoredKeys = new Set(Array.from(ignored, echoKey));
    const starts = sectionStarts(text);
    let section = 0;
    let last = new Map<string, { use: Use; at: number }>();
    const uses: Use[] = [];
    // Every word counts towards the distance, whether or not it can echo.
    chapterWords(text, readable).forEach((w, at) => {
      if (w.from >= (starts[section] ?? Infinity)) {
        while (w.from >= (starts[section] ?? Infinity)) section++;
        last = new Map();
      }
      const { from, to, text: shown, plain } = w;
      const base = plain.replace(/'s$/, "");
      if (isCommon(plain)) return;
      if (names.has(plain) || names.has(base)) return;
      if (overlapsLink(links, from, to) || (options.skipDialogue && inRanges(dialogue, from, to))) return;
      const key = echoKey(plain);
      if (ignoredKeys.has(key)) return;

      const use: Use = { from, to, text: shown, plain, before: Infinity, after: Infinity };
      const previous = last.get(key);
      if (previous) {
        const gap = at - previous.at - 1;
        if (gap <= options.echoDistance) use.before = previous.use.after = gap;
      }
      last.set(key, { use, at });
      uses.push(use);
    });
    return uses
      .filter((use) => use.before < Infinity || use.after < Infinity)
      .map((use): Finding => ({ from: use.from, to: use.to, note: note(use), mark: "word", stop: true, word: use.plain }));
  },
};

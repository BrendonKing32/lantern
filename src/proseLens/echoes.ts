import { inRanges } from "../../shared/dialogue";
import { overlapsLink } from "../../shared/wikilinks";
import { sectionStarts, wordsIn } from "./readable";
import type { Finding, Lens } from "./types";

/** Words too common to hear twice. Short words aren't here for being short: *eye* and *sky* are worth catching. */
const COMMON = new Set(
  `a an the this that these those such same other others another each every either neither both all any some none no
  not many much more most few less least several enough
  i me my mine myself you your yours yourself yourselves he him his himself she her hers herself it its itself
  we us our ours ourselves they them their theirs themselves one ones oneself em
  who whom whose which what whatever whoever someone somebody something anyone anybody anything
  everyone everybody everything nobody nothing
  about above across after against along alongside amid among around as at before behind below beneath beside
  besides between beyond by despite down during except for from in inside into near of off on onto out outside over
  past per round since through throughout till to toward towards under underneath until up upon with within without
  and but or nor so yet if because although though unless while whereas whether than when whenever where wherever
  how why
  am is are was were be been being do does did doing done have has had having can could may might must shall
  should will would ought cannot
  zero two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen
  eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred hundreds thousand thousands million
  millions dozen first once twice
  said say says saying ask asks asked asking
  just back like then there here now again still even only also too very quite rather almost already always never
  ever often sometimes perhaps maybe really away else instead soon later well next last own yes okay ok oh
  go goes going gone went come comes came coming get gets got getting gotten let lets o'clock y'all`.split(/\s+/),
);

/** Contractions, by their endings. A possessive 's isn't one: it's taken off. */
const CONTRACTION = /(?:n't|'d|'ll|'re|'ve|'m)$/;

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
  find: ({ text, readable, dialogue, links, names, ignored, options }) => {
    const ignoredKeys = new Set(Array.from(ignored, echoKey));
    const starts = sectionStarts(text);
    let section = 0;
    let last = new Map<string, { use: Use; at: number }>();
    const uses: Use[] = [];
    // Every word counts towards the distance, whether or not it can echo.
    wordsIn(readable).forEach((w, at) => {
      if (w.from >= (starts[section] ?? Infinity)) {
        while (w.from >= (starts[section] ?? Infinity)) section++;
        last = new Map();
      }
      // A closing single quote or a trailing dash comes with the word.
      const shown = w.text.replace(/['’-]+$/, "");
      const plain = w.plain.replace(/['-]+$/, "");
      const to = w.from + shown.length;
      const base = plain.replace(/'s$/, "");
      if (/^\p{N}/u.test(plain) || COMMON.has(base) || COMMON.has(plain) || CONTRACTION.test(plain)) return;
      if (names.has(plain) || names.has(base)) return;
      if (overlapsLink(links, w.from, to) || (options.skipDialogue && inRanges(dialogue, w.from, to))) return;
      const key = echoKey(plain);
      if (ignoredKeys.has(key)) return;

      const use: Use = { from: w.from, to, text: shown, plain, before: Infinity, after: Infinity };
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

import { inRanges } from "../../shared/dialogue";
import { chapterSentences } from "../readAloud";
import { isCommon } from "./commonWords";
import { echoKey } from "./echoes";
import { chapterWords, wordsIn, type Word } from "./readable";
import type { Finding, Lens } from "./types";

/** The common words whose forms are still told apart safely by echoKey. */
const COMMON_WITH_FORMS = new Set("say says saying ask asks asked asking go goes come comes coming get gets getting let lets".split(" "));

/**
 * What a single word is found by: its Echoes key. Echoes never compares common words, and their keys
 * run together (*here* and *her*, *one* and *on*, *as* and *a*), so most are found only as they are.
 */
const keyOf = (plain: string) => (isCommon(plain) && !COMMON_WITH_FORMS.has(plain) ? `=${plain}` : echoKey(plain));

interface Singles { exact: Set<string>; byKey: Map<string, string> }

function singlesOf(own: string[]): Singles {
  const exact = new Set<string>();
  const byKey = new Map<string, string>();
  for (const entry of own) {
    const words = wordsIn(entry);
    if (words.length !== 1) continue;
    const { plain } = words[0];
    if (plain === entry) exact.add(entry);
    if (!byKey.has(keyOf(plain))) byKey.set(keyOf(plain), entry);
  }
  return { exact, byKey };
}

/** The entry a word is marked for. With both "look" and "looking" on the list, each takes its own. */
const entryIn = ({ exact, byKey }: Singles, plain: string) => (exact.has(plain) ? plain : byKey.get(keyOf(plain)));

/** The entry on the list that covers a word, in any of its forms. */
export const ownEntryFor = (word: string, own: string[]): string | undefined => entryIn(singlesOf(own), word);

/** Where each run of words that can hold a phrase starts: a sentence or a line. */
function startsOf(text: string, readable: string, words: Word[]): boolean[] {
  const sentences = chapterSentences(text);
  let sentence = 0;
  let end = 0;
  return words.map((word) => {
    let starts = readable.slice(end, word.from).includes("\n");
    while (sentence < sentences.length && sentences[sentence].from <= word.from) { sentence++; starts = true; }
    end = word.to;
    return starts;
  });
}

interface Match { entry: string; at: number; size: number }

/** How many entries the bar names before "and 4 more". */
const NAMED = 5;

function tally(count: number, findings: Finding[]): string {
  const counts = new Map<string, number>();
  for (const { entry } of findings) if (entry !== undefined) counts.set(entry, (counts.get(entry) ?? 0) + 1);
  const most = [...counts].sort((a, b) => b[1] - a[1]);
  const named = most.slice(0, NAMED).map(([entry, n]) => `${entry} ${n}`).join(", ");
  return `${count} marked: ${named}${most.length > NAMED ? ` and ${most.length - NAMED} more` : ""}`;
}

/** The writer's own list. Names and dictionary words are marked too: the writer put them there. */
export const ownWords: Lens = {
  id: "own",
  label: "My words",
  options: ["skipDialogue"],
  ownList: "marks",
  tally,
  find: ({ text, readable, dialogue, own, options }) => {
    if (!own.length) return [];
    const words = chapterWords(text, readable);
    const skipped = (from: number, to: number) => options.skipDialogue && inRanges(dialogue, from, to);
    const singles = singlesOf(own);
    const phrases = new Map<string, { entry: string; words: string[] }[]>();
    for (const entry of own) {
      const parts = wordsIn(entry).map((w) => w.plain);
      if (parts.length > 1) phrases.set(parts[0], [...(phrases.get(parts[0]) ?? []), { entry, words: parts }]);
    }

    const matches: Match[] = [];
    const starts = phrases.size ? startsOf(text, readable, words) : [];
    words.forEach((word, at) => {
      for (const phrase of phrases.get(word.plain) ?? []) {
        const size = phrase.words.length;
        if (phrase.words.every((plain, i) => words[at + i]?.plain === plain && (i === 0 || !starts[at + i]))) {
          matches.push({ entry: phrase.entry, at, size });
        }
      }
      const entry = entryIn(singles, word.plain);
      if (entry !== undefined) matches.push({ entry, at, size: 1 });
    });

    // Where two overlap, the longer is marked; of two as long, the first.
    const length = ({ at, size }: Match) => words[at + size - 1].to - words[at].from;
    const taken = new Set<number>();
    const kept = matches
      .sort((a, b) => b.size - a.size || (a.size > 1 ? length(b) - length(a) : 0) || a.at - b.at)
      .filter(({ at, size }) => {
        const places = Array.from({ length: size }, (_, i) => at + i);
        // A phrase any of which is skipped speech isn't marked.
        if (places.some((i) => taken.has(i) || skipped(words[i].from, words[i].to))) return false;
        for (const i of places) taken.add(i);
        return true;
      })
      .sort((a, b) => a.at - b.at);

    const totals = new Map<string, number>();
    for (const { entry } of kept) totals.set(entry, (totals.get(entry) ?? 0) + 1);
    const seen = new Map<string, number>();
    return kept.map(({ entry, at, size }): Finding => {
      const nth = (seen.get(entry) ?? 0) + 1;
      seen.set(entry, nth);
      return {
        from: words[at].from, to: words[at + size - 1].to, entry,
        note: `“${entry}”, ${nth} of ${totals.get(entry)}`, mark: "word", stop: true,
      };
    });
  },
};

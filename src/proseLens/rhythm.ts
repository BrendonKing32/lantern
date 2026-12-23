import { inRanges } from "../../shared/dialogue";
import { chapterSentences } from "../readAloud";
import { wordsIn } from "./readable";
import type { Finding, Lens } from "./types";

// First guesses, to be adjusted after trying them on real chapters.
/** The most words in a short sentence, and in a medium one. */
const SHORT = 8;
const MEDIUM = 20;
/** A run is at least this many sentences in a row… */
const RUN = 4;
/** …whose longest and shortest differ by at most this many words. */
const SPREAD = 3;

interface Sentence {
  from: number;
  to: number;
  paragraph: number;
  words: number;
  /** Wholly speech, with Skip dialogue on: not tinted, and it ends a run. */
  skipped: boolean;
}

function runNote(run: Sentence[]): string {
  const lengths = run.map((s) => s.words);
  const least = Math.min(...lengths);
  const most = Math.max(...lengths);
  return `${run.length} sentences of ${least === most ? least : `${least} to ${most}`} ${most === 1 ? "word" : "words"}`;
}

/** The longest run that starts with `sentences[start]`. */
function runFrom(sentences: Sentence[], start: number): Sentence[] {
  const { paragraph } = sentences[start];
  let least = Infinity;
  let most = 0;
  let end = start;
  for (; end < sentences.length; end++) {
    const s = sentences[end];
    if (s.skipped || s.paragraph !== paragraph) break;
    least = Math.min(least, s.words);
    most = Math.max(most, s.words);
    if (most - least > SPREAD) break;
  }
  return sentences.slice(start, end);
}

export const rhythm: Lens = {
  id: "rhythm",
  label: "Rhythm",
  options: ["skipDialogue"],
  tally: (count) => `${count} ${count === 1 ? "run" : "runs"}`,
  // The tints are still there, so this names what wasn't found.
  none: "No runs in this chapter.",
  find: ({ text, readable, dialogue, options }) => {
    const words = wordsIn(readable);
    let next = 0;
    const sentences: Sentence[] = [];
    for (const { from, to, paragraph } of chapterSentences(text)) {
      while (next < words.length && words[next].from < from) next++;
      const first = next;
      while (next < words.length && words[next].from < to) next++;
      if (next === first) continue; // nothing in it a reader sees, such as a comment
      // By its words, so emphasis marks outside the quotation marks don't matter.
      const skipped = options.skipDialogue && inRanges(dialogue, words[first].from, words[next - 1].to);
      sentences.push({ from, to, paragraph, words: next - first, skipped });
    }

    const found: Finding[] = [];
    let runEnd = 0;
    sentences.forEach((s, i) => {
      if (i >= runEnd) {
        const run = runFrom(sentences, i);
        if (run.length >= RUN) {
          runEnd = i + run.length;
          found.push({ from: s.from, to: run[run.length - 1].to, note: runNote(run), mark: "run", stop: true });
        }
      }
      if (s.skipped) return;
      const mark = s.words <= SHORT ? "short" : s.words <= MEDIUM ? "medium" : "long";
      found.push({ from: s.from, to: s.to, note: "", mark, stop: false });
    });
    return found;
  },
};

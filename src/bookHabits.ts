// Habits: what repeats across a whole book, for Analytics → Book. Plain functions over the chapters'
// text, run in a web worker (bookHabits.worker.ts). See docs/design/book-habits.md.

import { dialogueRanges, inRanges } from "../shared/dialogue";
import { occurrenceAt } from "../shared/searchQuote";
import { findLinks } from "../shared/wikilinks";
import { isCommon } from "./proseLens/commonWords";
import { echoKey } from "./proseLens/echoes";
import { readableText, wordsIn, type Word } from "./proseLens/readable";
import { chapterSentences } from "./readAloud";

// First guesses, to be adjusted after trying them on real books.
/** The fewest words in a phrase, and the most. */
export const SHORTEST_PHRASE = 3;
/** The spec's first guess was 6, which broke "out of the corner of her eye" into overlapping pieces. */
export const LONGEST_PHRASE = 7;
/** The fewest uses a phrase is listed for. */
export const PHRASE_USES = 4;
/** How many more uses a phrase needs than a longer listed one it's part of. */
export const USES_ON_ITS_OWN = 4;
/** The most phrases shown. */
export const PHRASES_SHOWN = 50;
/** The fewest uses of a word that crowd a chapter. */
export const CROWDED_USES = 6;
/** How many times as often as in the rest of the book, for the chapter's length. */
export const CROWDED_TIMES = 4;
/** The most words shown for one chapter. */
export const CROWDED_SHOWN = 5;
/** Chapters shorter than this, in words, aren't looked at for crowded words. */
export const CROWDED_LENGTH = 500;
/** The fewest chapters with text that make a "rest of the book" to compare with. */
export const CROWDED_CHAPTERS = 3;
/** How many words two chapters share when they open or close alike. */
export const ALIKE_WORDS = 2;

/** These count as one word, so "shook his head" and "shook her head" are one phrase. */
const POSSESSIVE = new Set(["my", "your", "his", "her", "its", "our", "their"]);

/** A place in a chapter: where a phrase or word is used, or a sentence. */
export interface PhraseUse {
  /** The chapter's place in the list that was read. */
  chapter: number;
  /** Offsets in the chapter as written. */
  from: number;
  to: number;
}

export interface Phrase {
  /** What it's compared and ignored by: lowercase, with any possessive as *their*. */
  key: string;
  /** Its most common spelling. */
  shown: string;
  /** In reading order. Uses that overlap ("again and again and again") count once. */
  uses: PhraseUse[];
  chapters: number;
}

export interface CrowdedWord {
  /** What it's compared by, as in Echoes: *look*, *looked* and *looking* are one word. */
  key: string;
  /** Its most common spelling in the chapter. */
  shown: string;
  /** In the chapter, in order. */
  uses: PhraseUse[];
  /** How many times it's in the rest of the book. */
  elsewhere: number;
}

export interface CrowdedChapter {
  chapter: number;
  /** Most used first. The page shows the first CROWDED_SHOWN it isn't ignoring. */
  words: CrowdedWord[];
}

/** The sentence a chapter opens or closes with. */
export interface ChapterEnd extends PhraseUse {
  /** Its first words, or its last. */
  words: { from: number; to: number };
  /** The other chapters with the same ones. */
  alike: number[];
  /** Whether the chapter opens, or closes, with speech. */
  speech: boolean;
}

/** A row for each chapter with text, in reading order. */
export interface ChapterEnds {
  openings: ChapterEnd[];
  endings: ChapterEnd[];
}

export interface Habits {
  phrases: Phrase[];
  /** Null when the book has too few chapters with text to compare. */
  crowded: CrowdedChapter[] | null;
  ends: ChapterEnds;
}

export interface HabitsInput {
  /** The text of each chapter, in reading order. */
  texts: string[];
  /** Lowercased words from Story Guide names and aliases. */
  names: Set<string>;
  skipDialogue: boolean;
}

/** Markup inside a word: [[Mara]]'s, [[ferry]]s, *un*believable. */
const INSIDE_WORD = /^(?:(?:\]\]|[*_~`]+)['’]|\]\]|\*+)$/;

/** The words of a chapter. Markup is read as spaces, so a word with some inside it is put back together. */
function chapterWords(text: string, readable: string): Word[] {
  const out: Word[] = [];
  for (const word of wordsIn(readable)) {
    const last = out[out.length - 1];
    const between = last && word.from - last.to < 8 ? text.slice(last.to, word.from) : "";
    if (last && INSIDE_WORD.test(between)) {
      const apostrophe = /['’]$/.exec(between)?.[0] ?? "";
      last.text += apostrophe + word.text;
      last.plain += (apostrophe && "'") + word.plain;
      last.to = word.to;
    } else out.push(word);
  }
  return out;
}

/** Every word of the book that is counted, in order, with a number for each different one. */
interface BookWords {
  chapter: Int32Array;
  from: Int32Array;
  to: Int32Array;
  id: Int32Array;
  /** As written. */
  written: string[];
  /** 1 where a word doesn't follow on from the one before it. */
  starts: Uint8Array;
  /** By number: the word as compared, and whether it's common or a name. A phrase needs one that's neither. */
  plain: string[];
  passedOver: boolean[];
  /** By chapter: how many words it has, with those that aren't counted. */
  lengths: number[];
}

function bookWords({ texts, names, skipDialogue }: HabitsInput): BookWords {
  const chapter: number[] = [], from: number[] = [], to: number[] = [], id: number[] = [], starts: number[] = [];
  const written: string[] = [];
  const ids = new Map<string, number>();
  const plain: string[] = [];
  const passedOver: boolean[] = [];
  const lengths: number[] = [];
  const nameWords = new Set(Array.from(names, (name) => name.replace(/’/g, "'")));

  texts.forEach((text, index) => {
    const readable = readableText(text);
    const sentences = chapterSentences(text);
    const speech = skipDialogue ? dialogueRanges(text) : [];
    let sentence = 0;
    let spoken = 0;
    let end = 0;
    let broken = true;
    const all = chapterWords(text, readable);
    lengths.push(all.length);
    for (const word of all) {
      // A new sentence or line (a line is a paragraph, as dialogueRanges has it), or speech left out in between.
      while (sentence < sentences.length && sentences[sentence].from <= word.from) { sentence++; broken = true; }
      while (spoken < speech.length && speech[spoken].from <= word.from) { spoken++; broken = true; }
      if (readable.slice(end, word.from).includes("\n")) broken = true;
      end = word.to;
      if (skipDialogue && inRanges(speech, word.from, word.to)) { broken = true; continue; }

      const compared = POSSESSIVE.has(word.plain) ? "their" : word.plain;
      let n = ids.get(compared);
      if (n === undefined) {
        n = plain.length;
        ids.set(compared, n);
        plain.push(compared);
        passedOver.push(isCommon(compared) || nameWords.has(compared) || nameWords.has(compared.replace(/'s$/, "")));
      }
      chapter.push(index);
      from.push(word.from);
      to.push(word.to);
      id.push(n);
      written.push(word.text);
      starts.push(broken ? 1 : 0);
      broken = false;
    }
  });
  return {
    chapter: Int32Array.from(chapter), from: Int32Array.from(from), to: Int32Array.from(to), id: Int32Array.from(id),
    starts: Uint8Array.from(starts), written, plain, passedOver, lengths,
  };
}

/** The stretches of `size` words used often enough: which one starts at each word (-1 for none), and how often each is used. */
interface Level { at: Int32Array; counts: number[] }

/**
 * The next size up. A phrase can't be used more often than the words in it, so only those already
 * used enough are extended, and the many used once or twice are never kept.
 */
function extend({ id, starts, plain }: BookWords, shorter: Int32Array, size: number): Level {
  const at = new Int32Array(id.length).fill(-1);
  const numbers = new Map<number, number>();
  const counts: number[] = [];
  const last: number[] = [];
  for (let i = 0; i + size <= id.length; i++) {
    // With both halves in one sentence and overlapping, the whole is too. Two single words don't overlap.
    if (shorter[i] < 0 || shorter[i + 1] < 0 || (size === 2 && starts[i + 1])) continue;
    const key = shorter[i] * plain.length + id[i + size - 1];
    let n = numbers.get(key);
    if (n === undefined) {
      n = counts.length;
      numbers.set(key, n);
      counts.push(0);
      last.push(-size);
    }
    at[i] = n;
    if (i >= last[n] + size) {
      counts[n]++;
      last[n] = i;
    }
  }
  return { at: usedEnough(at, counts), counts };
}

function usedEnough(at: Int32Array, counts: number[]): Int32Array {
  for (let i = 0; i < at.length; i++) if (at[i] >= 0 && counts[at[i]] < PHRASE_USES) at[i] = -1;
  return at;
}

/** Where each phrase of one size is used, leaving out uses that overlap the one before. */
function usesOf({ at }: Level, size: number): Map<number, number[]> {
  const uses = new Map<number, number[]>();
  at.forEach((n, i) => {
    if (n < 0) return;
    const list = uses.get(n);
    if (!list) uses.set(n, [i]);
    else if (i >= list[list.length - 1] + size) list.push(i);
  });
  return uses;
}

const most = (tally: Map<string, number>) => [...tally].reduce((best, next) => (next[1] > best[1] ? next : best))[0];

/** The spelling used most, then the capitals used most with it. The first wins a tie. */
function shownAs(spellings: string[]): string {
  const tally = new Map<string, number>();
  const cased = new Map<string, Map<string, number>>();
  for (const spelling of spellings) {
    const lower = spelling.toLowerCase();
    tally.set(lower, (tally.get(lower) ?? 0) + 1);
    const inner = cased.get(lower) ?? new Map<string, number>();
    cased.set(lower, inner.set(spelling, (inner.get(spelling) ?? 0) + 1));
  }
  return most(cased.get(most(tally))!);
}

/**
 * Every phrase worth listing, most used first; the page shows the first PHRASES_SHOWN it isn't
 * ignoring. An ignored phrase stays in, so a shorter one inside it doesn't come up in its place.
 */
export function findPhrases(input: HabitsInput, words = bookWords(input)): Phrase[] {
  const singles = new Array<number>(words.plain.length).fill(0);
  for (const n of words.id) singles[n]++;
  const levels: Level[] = [];
  levels[1] = { at: usedEnough(words.id.slice(), singles), counts: singles };
  for (let size = 2; size <= LONGEST_PHRASE; size++) levels[size] = extend(words, levels[size - 1].at, size);

  /** By size, the numbers of the phrases listed. */
  const listed: Set<number>[] = [];
  const found: { size: number; uses: number[] }[] = [];
  for (let size = LONGEST_PHRASE; size >= SHORTEST_PHRASE; size--) {
    listed[size] = new Set();
    for (const [n, uses] of usesOf(levels[size], size)) {
      const start = uses[0];
      if (words.id.subarray(start, start + size).every((word) => words.passedOver[word])) continue;
      if (partOfLonger(uses, size, levels, listed)) continue;
      listed[size].add(n);
      found.push({ size, uses });
    }
  }
  found.sort((a, b) => b.uses.length - a.uses.length || b.size - a.size || a.uses[0] - b.uses[0]);

  return found.map(({ size, uses }) => {
    const spell = (at: number) => words.written.slice(at, at + size).join(" ");
    return {
      key: Array.from(words.id.subarray(uses[0], uses[0] + size), (n) => words.plain[n]).join(" "),
      shown: shownAs(uses.map(spell)),
      uses: uses.map((at) => ({ chapter: words.chapter[at], from: words.from[at], to: words.to[at + size - 1] })),
      chapters: new Set(uses.map((at) => words.chapter[at])).size,
    };
  });
}

/** Whether a longer listed phrase has all but a few of these uses inside it. */
function partOfLonger(uses: number[], size: number, levels: Level[], listed: Set<number>[]): boolean {
  for (let longer = size + 1; longer <= LONGEST_PHRASE; longer++) {
    const inside = new Map<number, number>();
    for (const use of uses) {
      const around = new Set<number>();
      for (let at = Math.max(0, use - (longer - size)); at <= use; at++) {
        const n = levels[longer].at[at];
        if (n >= 0 && listed[longer].has(n)) around.add(n);
      }
      for (const n of around) inside.set(n, (inside.get(n) ?? 0) + 1);
    }
    for (const count of inside.values()) if (uses.length - count < USES_ON_ITS_OWN) return true;
  }
  return false;
}

/**
 * The words each chapter uses far more than the rest of the book does. Words ignored in Echoes
 * stay in: the page leaves them out. With speech skipped, it's left out of lengths as well as counts.
 */
export function findCrowded(input: HabitsInput, words = bookWords(input)): CrowdedChapter[] | null {
  const { chapter, from, to, id, written, plain, passedOver, lengths } = words;
  if (lengths.filter((length) => length > 0).length < CROWDED_CHAPTERS) return null;
  const keys = plain.map((word, n) => (passedOver[n] ? null : echoKey(word)));
  const inBook = new Map<string, number>();
  const byChapter = lengths.map(() => ({ counted: 0, uses: new Map<string, number[]>() }));
  id.forEach((n, at) => {
    const here = byChapter[chapter[at]];
    here.counted++;
    const key = keys[n];
    if (key === null) return;
    inBook.set(key, (inBook.get(key) ?? 0) + 1);
    const list = here.uses.get(key);
    if (list) list.push(at);
    else here.uses.set(key, [at]);
  });

  const found: CrowdedChapter[] = [];
  byChapter.forEach(({ counted, uses }, index) => {
    const rest = id.length - counted;
    if (lengths[index] < CROWDED_LENGTH || rest === 0) return;
    const crowding: CrowdedWord[] = [];
    for (const [key, list] of uses) {
      const elsewhere = inBook.get(key)! - list.length;
      if (list.length < CROWDED_USES || list.length * rest < CROWDED_TIMES * elsewhere * counted) continue;
      crowding.push({
        key,
        shown: shownAs(list.map((at) => written[at])),
        uses: list.map((at) => ({ chapter: index, from: from[at], to: to[at] })),
        elsewhere,
      });
    }
    crowding.sort((a, b) => b.uses.length - a.uses.length || a.elsewhere - b.elsewhere || a.uses[0].from - b.uses[0].from);
    if (crowding.length) found.push({ chapter: index, words: crowding });
  });
  return found;
}

/** How each chapter opens and closes. Speech is always read here: opening with it is one of the habits. */
export function findEnds(texts: string[]): ChapterEnds {
  const openings: ChapterEnd[] = [];
  const endings: ChapterEnd[] = [];
  const openingWords: string[] = [];
  const endingWords: string[] = [];
  texts.forEach((text, chapter) => {
    const readable = readableText(text);
    const words = chapterWords(text, readable);
    if (!words.length) return;
    const sentences = chapterSentences(text);
    const speech = dialogueRanges(text);
    /** The sentence around a word, on its own line, without the markup at either end. */
    const around = (word: Word) => {
      const sentence = sentences.find((s) => s.from <= word.from && s.to > word.from);
      let from = Math.max(sentence?.from ?? 0, readable.lastIndexOf("\n", word.from) + 1);
      const lineEnd = readable.indexOf("\n", word.to);
      let to = Math.min(sentence?.to ?? text.length, lineEnd < 0 ? text.length : lineEnd);
      while (/\s/.test(readable[from])) from++;
      while (/\s/.test(readable[to - 1])) to--;
      return { from, to };
    };
    const add = (list: ChapterEnd[], keys: string[], at: { from: number; to: number }, last: boolean) => {
      const inside = words.filter((word) => word.from >= at.from && word.to <= at.to);
      const matched = last ? inside.slice(-ALIKE_WORDS) : inside.slice(0, ALIKE_WORDS);
      keys.push(matched.map((word) => word.plain).join(" "));
      list.push({
        chapter, ...at, alike: [],
        words: { from: matched[0].from, to: matched[matched.length - 1].to },
        speech: last ? inRanges(speech, at.to - 1, at.to) : inRanges(speech, at.from, at.from + 1),
      });
    };
    add(openings, openingWords, around(words[0]), false);
    add(endings, endingWords, around(words[words.length - 1]), true);
  });
  markAlike(openings, openingWords);
  markAlike(endings, endingWords);
  return { openings, endings };
}

function markAlike(ends: ChapterEnd[], keys: string[]) {
  const same = new Map<string, number[]>();
  ends.forEach(({ chapter }, i) => same.set(keys[i], [...(same.get(keys[i]) ?? []), chapter]));
  ends.forEach((end, i) => { end.alike = same.get(keys[i])!.filter((chapter) => chapter !== end.chapter); });
}

/** Everything Habits lists. */
export function findHabits(input: HabitsInput): Habits {
  const words = bookWords(input);
  return { phrases: findPhrases(input, words), crowded: findCrowded(input, words), ends: findEnds(input.texts) };
}

/**
 * The passage for the editor to select, and which copy of it in the chapter it is, counted as Search
 * counts. These are the chapter's own characters; a use that touches a link takes in all of it.
 */
export function quoteOf(text: string, { from, to }: PhraseUse): { quote: string; occurrence: number } {
  for (const link of findLinks(text)) {
    if (link.to <= from || link.from >= to) continue;
    from = Math.min(from, link.from);
    to = Math.max(to, link.to);
  }
  const quote = text.slice(from, to);
  return { quote, occurrence: occurrenceAt(text, quote, from) };
}

/** Characters kept each side of a use in the list. */
const BEFORE = 55;
const AFTER = 75;

/** Characters of an opening or ending kept in the list, besides the words compared. */
const SENTENCE = 160;

interface Excerpt { before: string; text: string; after: string }

/** A use with the words around it on its line, as a reader sees them. `readable` is the chapter's readableText. */
export function excerptOf(readable: string, use: { from: number; to: number }): Excerpt {
  const next = readable.indexOf("\n", use.to);
  return cut(readable, use, readable.lastIndexOf("\n", use.from) + 1, next < 0 ? readable.length : next, BEFORE, AFTER);
}

/** An opening or ending as a reader sees it, with the words it's compared by as `text`. A long one keeps the end that matters. */
export const endExcerpt = (readable: string, { from, to, words }: ChapterEnd): Excerpt =>
  cut(readable, words, from, to, SENTENCE, SENTENCE);

function cut(readable: string, { from, to }: { from: number; to: number }, lineStart: number, lineEnd: number, before: number, after: number): Excerpt {
  // Cut between words.
  let left = Math.max(lineStart, from - before);
  while (left > lineStart && left < from && /\S/.test(readable[left - 1])) left++;
  let right = Math.min(lineEnd, to + after);
  while (right < lineEnd && right > to && /\S/.test(readable[right])) right--;
  // Markup is blanked to spaces, which can leave one before a comma.
  const tidy = (s: string) => s.replace(/\s+/g, " ").replace(/ (?=[,.;:!?…”)])/g, "");
  const cutBefore = readable.slice(lineStart, left).trim() !== "";
  const cutAfter = readable.slice(right, lineEnd).trim() !== "";
  return {
    before: `${cutBefore ? "…" : ""}${tidy(readable.slice(left, from)).trimStart()}`,
    text: tidy(readable.slice(from, to)),
    after: `${tidy(readable.slice(to, right)).trimEnd()}${cutAfter ? "…" : ""}`,
  };
}

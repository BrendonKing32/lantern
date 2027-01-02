// Spellings: words a book spells two ways, for Analytics → Book. Plain functions over the chapters'
// text, run in the web worker Habits uses. The rules are in spellingRules.ts. See docs/design/spellings.md.

import { dialogueRanges, inRanges } from "../shared/dialogue";
import { spellingPair } from "../shared/spellings";
import type { PhraseUse } from "./bookHabits";
import { chapterWords, readableText } from "./proseLens/readable";
import { isCommon } from "./proseLens/commonWords";
import {
  comparesAsTwo, meansAnotherHyphenated, meansAnotherWithoutAccents, sameName, usUkVariants, withoutAccents,
} from "./spellingRules";

/** The most undecided pairs shown. */
export const PAIRS_SHOWN = 100;
/** The shortest name compared with others. */
export const SHORTEST_NAME = 5;

export type SpellingKind = "hyphens" | "usuk" | "accents" | "names";

export interface SpellingUse extends PhraseUse {
  /** What it would be in the other spelling, lowercase, with its own ending: *colours* for *colors*. */
  other: string;
  /** Whether it's in speech. */
  speech: boolean;
}

export interface SpellingForm {
  /** Its half of the pair's key. */
  spelling: string;
  /** As the book writes it, without an ending where it can be: what the row and its buttons say. */
  shown: string;
  /** In reading order. */
  uses: SpellingUse[];
}

export interface SpellingPair {
  /** What a choice is kept under, as in shared/spellings.ts. */
  key: string;
  kind: SpellingKind;
  /** The novel's own English first for US and UK pairs, and otherwise the one used most. */
  forms: [SpellingForm, SpellingForm];
}

export interface SpellingsInput {
  /** The text of each chapter, in reading order. */
  texts: string[];
  /** Lowercased words from Story Guide names and aliases, with straight apostrophes. */
  names: Set<string>;
  /** Whether the novel is in UK English, which puts that spelling first and decides nothing. */
  british: boolean;
}

/** A word of the book, or a part of one with hyphens, without a possessive 's. */
interface Token {
  chapter: number;
  from: number;
  to: number;
  text: string;
  /** Capital letters: none at the start, one after other words in a sentence, one where a sentence may start, or all of it. */
  capital: "none" | "name" | "start" | "all";
  speech: boolean;
  /** Whether a word that isn't a common one comes straight after it, as a noun does after "old-fashioned". */
  leads: boolean;
}

/** The chapter as read, without words in code or web addresses. The same length, so offsets hold. */
function comparedText(text: string): string {
  const blank = (s: string) => " ".repeat(s.length);
  return readableText(text.replace(/`[^`\n]+`/g, blank).replace(/(?:\bwww\.|[\w.+-]+@|\b[\w-]+(?:\.[\w-]+)*\.(?:com|org|net|co\.uk)\b)\S*/gi, blank));
}

/** Every word of the book by its lowercase spelling, whole and in parts, and words side by side that are joined elsewhere. */
class BookWords {
  readonly whole = new Map<string, Token[]>();
  readonly parts = new Map<string, Token[]>();
  /** Two words with a space between, by their letters. */
  readonly two = new Map<string, { plain: string; token: Token }[]>();

  constructor(texts: string[]) {
    const beside: { first: Token; second: Token }[] = [];
    texts.forEach((text, chapter) => {
      const readable = comparedText(text);
      const speech = dialogueRanges(text);
      let last: Token | null = null;
      for (const word of chapterWords(text, readable)) {
        // *un*believable and [[ferry]]s have markup inside, so they can't be taken apart. [[Mara]]'s can.
        const source = word.to - word.from === word.text.length ? word.text : /^[\p{L}\p{N}'’-]+(?=\s+['’]s$)/u.exec(readable.slice(word.from, word.to))?.[0];
        if (source === undefined || /^\p{M}/u.test(text.slice(word.to, word.to + 2))) { last = null; continue; }
        // "--" is a dash.
        for (const piece of source.matchAll(/(?:[^-]|-(?!-)(?<!--))+/g)) {
          const core = piece[0].replace(/^[-'’]+|[-'’]+$/g, "");
          if (!core) continue;
          const from = word.from + piece.index + piece[0].indexOf(core);
          const bare = core.replace(/['’]s$/i, "");
          const token = this.token(readable, chapter, from, bare, speech);
          add(this.whole, plainOf(bare), token);
          let at = 0;
          for (const part of bare.split("-")) {
            if (part) add(this.parts, plainOf(part), part === bare ? token : this.token(readable, chapter, from + at, part, speech));
            at += part.length + 1;
          }
          if (last && /^ +$/.test(text.slice(last.to, from)) && !bare.includes("-")) beside.push({ first: last, second: token });
          last = bare === core && !bare.includes("-") ? token : null;
        }
      }
    });
    const joined = new Set([...this.whole.keys()].map(lettersOf));
    for (const { first, second } of beside) {
      const [a, b] = [plainOf(first.text), plainOf(second.text)];
      if (!joined.has(a + b)) continue;
      add(this.two, a + b, {
        plain: `${a} ${b}`,
        token: { ...first, to: second.to, text: `${first.text} ${second.text}`, speech: first.speech && second.speech, leads: second.leads },
      });
    }
  }

  private token(readable: string, chapter: number, from: number, text: string, speech: ReturnType<typeof dialogueRanges>): Token {
    const to = from + text.length;
    const next = /^ +([\p{L}\p{N}'’]+)/u.exec(readable.slice(to, to + 40))?.[1];
    return {
      chapter, from, to, text, capital: capitalOf(readable, from, text), speech: inRanges(speech, from, to),
      leads: next !== undefined && !isCommon(plainOf(next)),
    };
  }
}

function add<T>(map: Map<string, T[]>, key: string, value: T) {
  const values = map.get(key);
  if (values) values.push(value);
  else map.set(key, [value]);
}

const plainOf = (text: string) => text.toLowerCase().replace(/’/g, "'");
const lettersOf = (plain: string) => plain.replace(/-/g, "");

const TITLE = /(?<!\p{L})(?:Mrs?|Ms|Mx|Dr|St|Prof|Capt|Col|Gen|Lt|Sgt|Rev)\.$/u;

/** A capital counts as a name's only after a word or comma: after a full stop or a quotation mark, any word may have one. */
export function capitalOf(readable: string, from: number, text: string): Token["capital"] {
  if (!/^\p{Lu}/u.test(text)) return "none";
  if (text.length > 1 && text === text.toUpperCase()) return "all";
  let before = from - 1;
  while (readable[before] === " ") before--;
  if (readable[before] === "." && TITLE.test(readable.slice(Math.max(0, before - 5), before + 1))) return "name";
  return /[\p{L}\p{N},;'’-]/u.test(readable[before] ?? "\n") ? "name" : "start";
}

/** The two halves of each pair while they're gathered. */
class Pairs {
  private readonly found = new Map<string, { kind: SpellingKind; halves: Map<string, SpellingUse[]>; named: boolean }>();

  add(kind: SpellingKind, spelling: string, opposite: string, tokens: Token[], other: string) {
    const key = spellingPair(spelling, opposite);
    const pair = this.found.get(key) ?? { kind, halves: new Map<string, SpellingUse[]>(), named: false };
    this.found.set(key, pair);
    // A pair two rules find is listed once, under the first.
    if (pair.kind !== kind) return;
    if (isName(tokens)) pair.named = true;
    const uses = pair.halves.get(spelling) ?? [];
    pair.halves.set(spelling, uses);
    for (const { chapter, from, to, speech } of tokens) uses.push({ chapter, from, to, other, speech });
  }

  list(texts: string[], ukFirst: boolean): SpellingPair[] {
    const pairs: SpellingPair[] = [];
    for (const [key, { kind, halves, named }] of this.found) {
      const [a, b] = key.split("\n");
      const [first, second] = [halves.get(a), halves.get(b)];
      if (!first?.length || !second?.length) continue;
      for (const uses of [first, second]) uses.sort((x, y) => x.chapter - y.chapter || x.from - y.from);
      const forms = shownForms(texts, [{ spelling: a, uses: first }, { spelling: b, uses: second }], named);
      const swap = kind === "usuk" ? isUk(a) !== ukFirst : forms[1].uses.length > forms[0].uses.length;
      if (swap) forms.reverse();
      pairs.push({ key, kind, forms });
    }
    // One stray use is the likeliest slip, and the more there are of the other the likelier.
    return pairs.sort((x, y) => rarer(x).uses.length - rarer(y).uses.length || commoner(y).uses.length - commoner(x).uses.length || (x.key < y.key ? -1 : 1));
  }
}

/** Whether half of a US and UK pair's key is the UK spelling. */
const isUk = (spelling: string) => usUkVariants(spelling).some(({ uk }) => uk === spelling);

/** The form used less. Level, it's the second. */
export const rarer = ({ forms: [a, b] }: SpellingPair): SpellingForm => (a.uses.length < b.uses.length ? a : b);
export const commoner = (pair: SpellingPair): SpellingForm => pair.forms[rarer(pair) === pair.forms[0] ? 1 : 0];

/**
 * What to call each form: the pair's own spellings if the book has either, or else the rarer form's
 * first use and its match. Only a name keeps its capital.
 */
function shownForms(texts: string[], halves: [Omit<SpellingForm, "shown">, Omit<SpellingForm, "shown">], named: boolean): [SpellingForm, SpellingForm] {
  const written = ({ chapter, from, to }: PhraseUse) => texts[chapter].slice(from, to);
  const casings = halves.map(({ uses }) => {
    const byPlain = new Map<string, string[]>();
    for (const use of uses) add(byPlain, plainOf(written(use)), written(use));
    return byPlain;
  });
  let names = halves.map(({ spelling }) => spelling);
  if (!casings.some((byPlain, i) => byPlain.has(names[i]))) {
    const rare = halves[0].uses.length < halves[1].uses.length ? 0 : 1;
    const use = halves[rare].uses[0];
    names = rare === 0 ? [plainOf(written(use)), use.other] : [use.other, plainOf(written(use))];
  }
  const cased = names.map((name, i) => {
    const spellings = named ? casings[i].get(name) ?? [] : [];
    return spellings.find((s) => s === s.toLowerCase()) ?? spellings.find((s) => s !== s.toUpperCase()) ?? name;
  });
  return [{ ...halves[0], shown: cased[0] }, { ...halves[1], shown: cased[1] }];
}

/**
 * grey/gray, colour/color. With a capital in mid-sentence it's a name: Dorian Gray, Pearl Harbor. In a
 * book with such a name, or one in its Story Guide, so may one that starts a sentence be.
 */
function findUsUk({ parts }: BookWords, guide: Set<string>, pairs: Pairs) {
  for (const [plain, tokens] of parts) {
    const named = guide.has(plain) || tokens.some((token) => token.capital === "name");
    for (const { us, uk, side, other } of usUkVariants(plain)) {
      const common = named ? tokens.filter((token) => token.capital === "none" || token.capital === "all") : tokens;
      if (common.length) pairs.add("usuk", side === "us" ? us : uk, side === "us" ? uk : us, common, other);
    }
  }
}

/**
 * Add two spellings. Two plurals go with their singular when the book has that in either spelling, so
 * café, cafés and cafes are one row.
 */
function addPair(pairs: Pairs, kind: SpellingKind, a: [string, Token[]], b: [string, Token[]], find: (plain: string) => Token[] | undefined) {
  let keys = [a[0], b[0]];
  if (keys.every((plain) => /\p{L}{2}[^s\P{L}]s$/u.test(plain))) {
    const singular = keys.map((plain) => plain.slice(0, -1));
    const [one, other] = singular.map(find);
    if (one || other) {
      keys = singular;
      // With both, they're found as a pair themselves.
      if (one && !other) pairs.add(kind, keys[0], keys[1], one, keys[1]);
      if (other && !one) pairs.add(kind, keys[1], keys[0], other, keys[0]);
    }
  }
  pairs.add(kind, keys[0], keys[1], a[1], b[0]);
  pairs.add(kind, keys[1], keys[0], b[1], a[0]);
}

function findAccents({ whole }: BookWords, pairs: Pairs) {
  for (const [plain, tokens] of whole) {
    const without = withoutAccents(plain);
    const bare = without === plain ? undefined : whole.get(without);
    if (!bare || meansAnotherWithoutAccents(lettersOf(without))) continue;
    addPair(pairs, "accents", [plain, tokens], [without, bare], (word) => whole.get(word));
  }
}

/** good-bye/goodbye/good bye. With all three, the one used most is paired with each of the others. */
function findHyphens({ whole, two }: BookWords, pairs: Pairs) {
  const letters = new Map<string, Map<string, Token[]>>();
  for (const [plain, tokens] of whole) {
    if (!plain.includes("-") || !canHyphenate(plain)) continue;
    const key = lettersOf(plain);
    const forms = letters.get(key) ?? new Map<string, Token[]>();
    letters.set(key, forms.set(plain, tokens));
  }
  for (const [key, forms] of letters) {
    const joined = whole.get(key);
    if (joined && !meansAnotherHyphenated(key)) forms.set(key, joined);
  }
  for (const [key, open] of two) {
    const forms = letters.get(key) ?? new Map<string, Token[]>();
    const joined = whole.get(key);
    for (const { plain, token } of open) {
      const [first, second] = plain.split(" ");
      if (!comparesAsTwo(first, second)) continue;
      const hyphenated = whole.get(`${first}-${second}`)?.filter((use) => !use.leads);
      // "the green land" isn't Greenland.
      const others = [...(joined ?? []), ...(hyphenated ?? [])];
      if (!others.length || (isName(others) && token.capital === "none")) continue;
      add(forms, plain, token);
      if (joined) forms.set(key, joined);
    }
    letters.set(key, forms);
  }
  for (const forms of letters.values()) {
    if (forms.size < 2) continue;
    const [[most], ...others] = [...forms].sort((a, b) => b[1].length - a[1].length || (a[0] < b[0] ? -1 : 1));
    for (const [plain] of others) {
      // A hyphen before a noun joins two words that are apart elsewhere: an eighteenth-century house.
      const uses = (own: string, opposite: string) =>
        forms.get(own)!.filter((token) => !(own.includes("-") && opposite.includes(" ") && token.leads));
      addPair(pairs, "hyphens", [most, uses(most, plain)], [plain, uses(plain, most)], (word) => whole.get(word));
    }
  }
}

/** Not "b-but" or "y-yes", which are stammers. "e-mail" is a word. */
const canHyphenate = (plain: string) => plain.split("-").every((part, i) => part.length > 1 || (i === 0 && part === "e"));

const isName = (tokens: Token[]) => tokens.some((token) => token.capital === "name") && tokens.every((token) => token.capital !== "none");

/** Katherine/Katharine: two words that always have a capital in mid-sentence and differ by one letter. */
function findNames({ parts }: BookWords, guide: Set<string>, pairs: Pairs) {
  const names = [...parts].filter(([plain, tokens]) => plain.length >= SHORTEST_NAME && /^\p{L}+$/u.test(plain) && isName(tokens));
  // Two words one letter apart are the same with some letter taken out of one or both.
  const near = new Map<string, number[]>();
  names.forEach(([plain], i) => {
    for (const key of new Set([plain, ...Array.from(plain, (_, at) => plain.slice(0, at) + plain.slice(at + 1))])) {
      near.set(key, [...(near.get(key) ?? []), i]);
    }
  });
  const seen = new Set<string>();
  for (const group of near.values()) {
    for (const i of group) for (const j of group) {
      if (i >= j || seen.has(`${i} ${j}`)) continue;
      seen.add(`${i} ${j}`);
      const [[a, first], [b, second]] = [names[i], names[j]];
      if (!sameName(a, b) || (guide.has(a) && guide.has(b)) || withoutAccents(a) === withoutAccents(b)) continue;
      pairs.add("names", a, b, first, b);
      pairs.add("names", b, a, second, a);
    }
  }
}

/** Every pair the book has both of, those with the fewest uses of the rarer form first. */
export function findSpellings({ texts, names, british }: SpellingsInput): SpellingPair[] {
  const words = new BookWords(texts);
  const pairs = new Pairs();
  findUsUk(words, names, pairs);
  findHyphens(words, pairs);
  findAccents(words, pairs);
  findNames(words, names, pairs);
  return pairs.list(texts, british);
}

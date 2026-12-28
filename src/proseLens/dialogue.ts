import type { TextRange } from "../../shared/dialogue";
import { sectionStarts, wordsIn, type Word } from "./readable";
import type { Finding, Lens } from "./types";

/** The tags readers pass over. Only tinted, so the writer can see how thick they are on the page. */
const PLAIN = new Set(["said", "says", "asked", "asks"]);

const SPEECH_VERBS = new Set([
  ...PLAIN,
  ...`replied replies answered answers whispered whispers murmured murmurs muttered mutters mumbled mumbles
  shouted shouts yelled yells cried cries called calls screamed screams shrieked shrieks snapped snaps barked barks
  growled growls hissed hisses snarled snarls sighed sighs groaned groans moaned moans laughed laughs
  chuckled chuckles giggled giggles sobbed sobs breathed breathes gasped gasps croaked croaks rasped rasps
  purred purrs cooed coos drawled drawls stammered stammers stuttered stutters exclaimed exclaims declared declares
  announced announces stated states remarked remarks observed observes commented comments noted notes added adds
  continued continues began begins finished finishes interrupted interrupts interjected interjects insisted insists
  protested protests objected objects argued argues retorted retorts countered counters admitted admits
  confessed confesses conceded concedes agreed agrees promised promises warned warns threatened threatens
  demanded demands ordered orders commanded commands begged begs pleaded pleads urged urges suggested suggests
  offered offers explained explains repeated repeats echoed echoes mused muses wondered wonders teased teases
  joked jokes lied lies quipped quips`.split(/\s+/),
]);

/** A tag is among this many words after the speech, or this many before it. */
const WORDS_AFTER = 5;
const WORDS_BEFORE = 6;
/** The fewest spoken paragraphs in a row, with nothing else in them, that make a run. A first guess. */
const RUN = 6;

const CLOSES: Record<string, string> = { "“": "”", '"': '"', "‘": "’", "'": "'" };

/** Speech with no closing mark, which dialogueRanges ends with its paragraph. */
const leftOpen = (text: string, { from, to }: TextRange) => to - from < 2 || text[to - 1] !== CLOSES[text[from]];

/** Whether speech ends in a full stop inside its closing mark. An ellipsis, "..." too, isn't one. */
const endsInFullStop = (speech: string) => /(?:^|[^.])\.[\s”"’']*$/.test(speech);

/**
 * The full stop after a title or an initial, with a name to follow: "Mr. Hale", "J. Hale". It doesn't
 * end the sentence. "I" is left out, as it's more often the word.
 */
const NAME_STOP = /(?<![\p{L}\p{N}])(?:Mrs?|Ms|Mx|Dr|Prof|St|Rev|Fr|Capt|Lt|Sgt|Cpl|Col|Maj|Gen|(?!I)\p{Lu})\.(?=\s*\p{Lu})/gu;

/** The words outside speech between two pieces of it, or between one and an end of the paragraph. */
interface Narration extends TextRange {
  words: Word[];
  after?: TextRange;
  before?: TextRange;
}

/** The verb that attributes the speech on either side. Speech before it has first claim. */
function tagIn({ from, to, words, after, before }: Narration, readable: string): Word | undefined {
  const narration = readable.slice(from, to).replace(NAME_STOP, (name) => `${name.slice(0, -1)} `);
  if (after && !endsInFullStop(readable.slice(after.from, after.to))) {
    const stop = narration.search(/[.!?;:]/);
    const end = stop < 0 ? to : from + stop;
    const tag = words.slice(0, WORDS_AFTER).find((w) => w.from < end && SPEECH_VERBS.has(w.plain));
    if (tag) return tag;
  }
  if (!before || !/[,:]\s*$/.test(narration)) return undefined;
  const sentence = from + Math.max(...[".", "!", "?"].map((mark) => narration.lastIndexOf(mark))) + 1;
  return words.slice(-WORDS_BEFORE).filter((w) => w.from >= sentence && SPEECH_VERBS.has(w.plain)).at(-1);
}

const counted = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

export const dialogue: Lens = {
  id: "dialogue",
  label: "Dialogue",
  options: [],
  tally: (_count, findings) => {
    const marked = (mark: Finding["mark"]) => findings.filter((f) => f.mark === mark).length;
    const [tags, runs, plain] = [marked("word"), marked("run"), marked("quiet")];
    return [tags && counted(tags, "other tag"), runs && counted(runs, "run"), plain && `${plain} said or asked`].filter(Boolean).join(", ");
  },
  // said and asked may still be tinted, so this names what wasn't found.
  none: "No other tags or long runs in this chapter.",
  find: ({ text, readable, dialogue: ranges, ignored }) => {
    const found: Finding[] = [];
    const breaks = new Set(sectionStarts(text));
    const words = wordsIn(readable);
    let nextWord = 0;
    let nextRange = 0;

    let run: TextRange & { lines: number } = { from: 0, to: 0, lines: 0 };
    const endRun = () => {
      if (run.lines >= RUN) {
        found.push({ from: run.from, to: run.to, note: `${run.lines} lines of speech with no speaker named`, mark: "run", stop: true });
      }
      run = { from: 0, to: 0, lines: 0 };
    };

    let start = 0;
    for (const line of text.split("\n")) {
      const from = start;
      const to = from + line.length;
      start = to + 1;

      const speech: TextRange[] = [];
      for (; nextRange < ranges.length && ranges[nextRange].from < to; nextRange++) {
        const r = ranges[nextRange];
        if (readable.slice(r.from, r.to).trim()) speech.push(r); // not quotation marks in a heading or comment
      }
      if (!speech.length) {
        while (nextWord < words.length && words[nextWord].from < to) nextWord++;
        // Blank lines and comments don't come between two lines of speech.
        if (breaks.has(from) || readable.slice(from, to).trim()) endRun();
        continue;
      }

      const narration: Narration[] = [];
      for (let i = 0; i <= speech.length; i++) {
        const gap: Narration = { from: speech[i - 1]?.to ?? from, to: speech[i]?.from ?? to, words: [], after: speech[i - 1], before: speech[i] };
        while (nextWord < words.length && words[nextWord].from < gap.from) nextWord++;
        while (nextWord < words.length && words[nextWord].from < gap.to) gap.words.push(words[nextWord++]);
        if (gap.words.length) narration.push(gap);
      }

      if (narration.length || leftOpen(text, speech[speech.length - 1])) endRun();
      else {
        if (!run.lines) run.from = from + line.length - line.trimStart().length;
        run.to = from + line.trimEnd().length;
        run.lines++;
      }

      for (const gap of narration) {
        const tag = tagIn(gap, readable);
        if (!tag) continue;
        if (PLAIN.has(tag.plain)) found.push({ from: tag.from, to: tag.to, note: "", mark: "quiet", stop: false });
        else if (!ignored.has(tag.plain)) {
          found.push({ from: tag.from, to: tag.to, note: `“${tag.text}”`, mark: "word", stop: true, word: tag.plain });
        }
      }
    }
    endRun();
    return found;
  },
};

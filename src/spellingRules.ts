// The rules behind Spellings: which two words are one word spelled two ways. Each list of words that
// only look alike sits beside the rule it's for. See docs/design/spellings.md.

import { isCommon } from "./proseLens/commonWords";

/** A word, the same word spelled the other way, and the pair the two belong to. */
export interface Variant {
  /** The pair's own spellings: the word without its ending, US first. */
  us: string;
  uk: string;
  /** Which of them the word goes with. */
  side: "us" | "uk";
  /** The word with its own ending, spelled the other way. */
  other: string;
}

const words = (list: string) => new Set(list.trim().split(/\s+/));

/** Endings rules: a stem, the part that differs, and what may follow it. */
interface EndingRule {
  uk: string;
  us: string;
  /** What may follow in both spellings, longest first once sorted. */
  after: string[];
  /** Whether the letters before the ending can have this rule. */
  stem: (stem: string) => boolean;
  /** What follows the stem in the pair's own spellings. */
  base?: [us: string, uk: string];
}

const list = (text: string) => ["", ...words(text)].sort((a, b) => b.length - a.length);
const vowelGroups = (s: string) => s.match(/[aeiouy]+/g)?.length ?? 0;

/** *pour/pore*, *tour/tor*, *four/for*, *scour/score*: with these stems the two are different words. */
const NOT_OUR = words("sc fl");
/** *prise/prize*, *wise/wize*, *size*, *seize*, *rise*. */
const NOT_ISE = words("pr w s se r");
/** *metre/meter*, *timbre/timber*, *livre/liver*, *lettre/letter*, *chambre/chamber*. */
const NOT_RE = words("met timb liv lett chamb");
/** *unfilled/unfiled*, *refilling/refiling*, *untilled/untiled*. */
const NOT_LL = words("unfi refi unti");

const ISE_AFTER = ["e", "es", "ed", "er", "ers", "ing", "ings", "ingly", "able", "ation", "ations", "ational"];
const RE_STEM = /[bcght]$/;
const reStem = (s: string) => s.length >= 3 && RE_STEM.test(s) && !NOT_RE.has(s);
const llStem = (s: string) => /[^aeiou][aeiou]$/.test(s) && vowelGroups(s) >= 2 && !NOT_LL.has(s);

const ENDINGS: EndingRule[] = [
  {
    uk: "our", us: "or", stem: (s) => s.length >= 2 && !NOT_OUR.has(s),
    after: list("s ed ing ings er ers ful fully less lessly ly y able ably ite ites itism al ally ism ist ists hood hoods liness"),
  },
  // Not *-yses*: "analyses" is also the plural of "analysis", in both.
  { uk: "ys", us: "yz", stem: (s) => s.length >= 3, after: ["e", "ed", "er", "ers", "ing"], base: ["yze", "yse"] },
  { uk: "is", us: "iz", stem: (s) => !NOT_ISE.has(s), after: ISE_AFTER, base: ["ize", "ise"] },
  { uk: "re", us: "er", stem: reStem, after: ["", "s", "d:ed", "piece", "pieces", "goer", "goers"] },
  { uk: "ring", us: "ering", stem: reStem, after: [""], base: ["er", "re"] },
  // One row for travelled, travelling and traveller.
  {
    uk: "ll", us: "l", stem: llStem, base: ["led", "lled"],
    after: ["ed", "ing", "ings", "er", "ers", "or", "ors", "ous", "ously", "est"],
  },
];

/**
 * Pairs no ending covers: the US spelling, the UK spelling, then what may follow both. An ending
 * written a/b differs between them. Left out because each is its own word: *practise/practice*,
 * *licence/license*, *storey/story*, *cheque/check*, *draught/draft*, *kerb/curb*, *tyre/tire*,
 * *disc/disk*, *whisky/whiskey*.
 */
const PAIRS = `
  gray grey s ed ing er est ish ness ly
  plow plough s ed ing man men share shares
  program programme s
  defense defence s less
  offense offence s
  pretense pretence s
  skeptic sceptic s al ally ism
  mold mould s ed ing y er ers ering ered
  molt moult s ed ing
  smolder smoulder s ed ing
  jewelry jewellery
  jeweler jeweller s
  aluminum aluminium
  pajama pyjama s
  pajamas pyjamas
  mustache moustache s d
  ax axe
  airplane aeroplane s
  maneuver manoeuvre s ed/d ing/- able/-
  maneuvering manoeuvring
  jail gaol s ed er ers
  judgment judgement s al
  acknowledgment acknowledgement s
  aging ageing
  catalog catalogue s ed/d
  dialog dialogue s
  analog analogue s
  cozy cosy
  cozier cosier
  cozily cosily
  coziness cosiness
  inquire enquire s d r rs
  inquiring enquiring ly
  inquiry enquiry
  inquiries enquiries
  omelet omelette s
  fulfill fulfil s ment
  enroll enrol s ment ments
  instill instil s
  distill distil s
  skillful skilful ly ness
  willful wilful ly ness
  installment instalment s
  chili chilli
  donut doughnut s
  toward towards
  anesthetic anaesthetic s
  anesthesia anaesthesia
  encyclopedia encyclopaedia s
  medieval mediaeval
  archeology archaeology
  archeologist archaeologist s
  esthetic aesthetic s ally
  fetus foetus es
  hemorrhage haemorrhage s d
  diarrhea diarrhoea
  pediatric paediatric s
  orthopedic orthopaedic s
  estrogen oestrogen
  sulfur sulphur ous
  yogurt yoghurt s
  specialty speciality
  phony phoney
  licorice liquorice
  artifact artefact s
  cipher cypher s
  gypsy gipsy
  gypsies gipsies
  woolen woollen s
  wooly woolly
  fueled fuelled
  fueling fuelling
  dialed dialled
  dialing dialling
  dueling duelling
  cruelest cruellest
  crueler crueller
  marvelous marvellous ly
  councilor councillor s
  wagon waggon s er ers
  draftsman draughtsman
  drafty draughty
  snowplow snowplough s
  somber sombre ly ness
  meager meagre ly ness
`.trim().split("\n").map((line) => line.trim().split(/\s+/));

const listed = new Map<string, Variant[]>();
const addListed = (word: string, variant: Variant) => listed.set(word, [...(listed.get(word) ?? []), variant]);
for (const [us, uk, ...endings] of PAIRS) {
  for (const ending of ["", ...endings]) {
    const [a, b = a] = ending.split("/");
    if (b === "-") continue;
    addListed(us + a, { us, uk, side: "us", other: uk + b });
    addListed(uk + b, { us, uk, side: "uk", other: us + a });
  }
}

/** The ways a word (lowercase) could be the US or UK spelling of another. The other may be no word at all: only a book with both counts. */
export function usUkVariants(word: string): Variant[] {
  const found = listed.get(word);
  if (found) return found;
  const out: Variant[] = [];
  for (const { uk, us, after, stem: allowed, base } of ENDINGS) {
    for (const side of ["uk", "us"] as const) {
      const [own, others] = side === "uk" ? [uk, us] : [us, uk];
      for (const ending of after) {
        // "d:ed" is centred and centered.
        const [ukAfter, usAfter = ukAfter] = ending.split(":");
        const [ownAfter, otherAfter] = side === "uk" ? [ukAfter, usAfter] : [usAfter, ukAfter];
        if (!word.endsWith(own + ownAfter)) continue;
        const stem = word.slice(0, word.length - own.length - ownAfter.length);
        if (!stem || !allowed(stem)) continue;
        out.push({ us: stem + (base?.[0] ?? us), uk: stem + (base?.[1] ?? uk), side, other: stem + others + otherAfter });
        break;
      }
    }
  }
  return out;
}

/**
 * Two words that are one word spelled apart, though one of them is common. Any other pair with a
 * common word in it only sits side by side: *of ten/often*, *in to/into*, *every day/everyday*,
 * *may be/maybe*, *all ready/already*, *any one/anyone*, *who ever/whoever*, *to day/today*.
 */
const APART = new Set([
  "for ever", "any where", "no where", "some where", "every where", "any thing", "some thing", "every thing", "every body",
  "any how", "some how", "some what", "which ever", "up stairs", "down stairs", "an other", "with out", "in stead", "more over",
  "my self", "him self", "her self", "it self", "your self", "them selves", "our selves", "your selves", "to morrow",
]);
/** Two words that mean something else joined or hyphenated, though neither is common: *run away/runaway*, *stand still/standstill*. */
const NOT_JOINED = new Set([
  "run away", "stand still", "break down", "break fast", "draw back", "set back", "play ground", "pass word", "rain bow", "sun day",
  "green house", "dark room", "black bird", "black board", "hot house", "some day", "man kind", "green land", "high land", "round about",
]);

/** Whether two words side by side can be another spelling of the two joined or hyphenated. */
export function comparesAsTwo(first: string, second: string): boolean {
  const two = `${first} ${second}`;
  return APART.has(two) || (first.length > 1 && second.length > 1 && !isCommon(first) && !isCommon(second) && !NOT_JOINED.has(two));
}

/** Joined words that mean something else with a hyphen: *recover/re-cover*. */
const NOT_HYPHENATED = words(`
  recover recovered recovering recovery resign resigned resigning reform reformed reforming resent relay relaid
  repress repressed remark remarked recollect recollected resort resorted reserve reserved retreat retreated
  redress redressed represent represented release released repair repaired restore restored research
  rebound recreation recreate recreated resound resounded resolve resolved coop
`);

export const meansAnotherHyphenated = (letters: string) => NOT_HYPHENATED.has(letters);

/** Words that are another word without the accent: *résumé/resume*, *père/pere*, *là/la*. By the letters alone. */
const NOT_ACCENTS = words(`
  resume resumes expose exposes exposed rose roses pate pates lame mate mates pique piques sake mere meres pere peres the
  learned beloved blessed aged cursed winged peche marche passe cure conge tire canon canons pinon ano
  des sur pres ete cote cotes peches moire
`);

export const withoutAccents = (word: string) => word.normalize("NFD").replace(/\p{M}/gu, "");
export const meansAnotherWithoutAccents = (letters: string) => letters.length < 3 || NOT_ACCENTS.has(letters);

/** Names one letter apart that are two names: most are a man's and a woman's. */
const NOT_NAMES = new Set(["frances francis", "louis louise", "denis denise", "jonas jones", "balan balin", "marian marion", "justin justine", "pauline paulina"]);
/** Letters one name can have for another, as they can sound alike: *Katherine/Katharine*, *Erik/Eric*, *Gomes/Gomez*. */
const ALIKE = ["aeiouy", "ckq", "cs", "sz", "gj", "vw", "fv", "mn", "dt", "iy"];
/** In a name of five letters, where other swaps make another name (Byron, Baron): *Bryan/Brian*, *Karin/Carin*. */
const SAME_SOUND = ["iy", "ck", "sz"];
const soundAlike = (a: string, b: string, sets = ALIKE) => a === b || sets.some((set) => set.includes(a) && set.includes(b));

/**
 * Whether two lowercase names can be one name spelled two ways: one letter added, dropped, changed
 * or swapped with the next. Left out, because they are nearly always two names or forms of one:
 * another first letter (Holland, Tolland), an ending (Weston, Westons; Persia, Persian; Plata,
 * Plato; Englishman, Englishmen), and a letter that changes the sound (Iceland, Ireland; Price, Prince).
 */
export function sameName(a: string, b: string): boolean {
  if (a === b || a[0] !== b[0] || NOT_NAMES.has([a, b].sort().join(" "))) return false;
  // Americans and Americas are no nearer than American and America.
  if (a.endsWith("s") && b.endsWith("s")) return sameName(a.slice(0, -1), b.slice(0, -1));
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  let i = 0;
  while (i < short.length && short[i] === long[i]) i++;
  if (long.length === short.length + 1) {
    if (i < short.length) {
      // A letter that hardly changes the sound: Alison and Allison, Jonson and Johnson, Thomson and Thompson. Not Price and Prince.
      const added = long[i];
      return short.slice(i) === long.slice(i + 1)
        && (/[aeiouyh]/.test(added) || soundAlike(added, long[i - 1]) || soundAlike(added, long[i + 1]) || (added === "p" && long[i - 1] === "m"));
    }
    // At the end: Clark and Clarke, Hanna and Hannah, Swan and Swann.
    return long.endsWith("e") || long.endsWith("ah") || long[i] === long[i - 1] && long[i] !== "s";
  }
  if (long.length !== short.length) return false;
  if (short[i] === long[i + 1] && short[i + 1] === long[i]) return short.slice(i + 2) === long.slice(i + 2);
  if (short.slice(i + 1) !== long.slice(i + 1)) return false;
  if (i === short.length - 1 || short.length <= 5) return soundAlike(short[i], long[i], SAME_SOUND);
  return soundAlike(short[i], long[i]) && !(i === short.length - 2 && /m[ae]n$/.test(short) && /m[ae]n$/.test(long));
}

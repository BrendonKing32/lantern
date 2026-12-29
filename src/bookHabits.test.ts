import { describe, expect, it } from "vitest";
import {
  ALIKE_WORDS, CROWDED_CHAPTERS, CROWDED_LENGTH, CROWDED_TIMES, CROWDED_USES, endExcerpt, excerptOf, findCrowded, findEnds, findHabits, findPhrases,
  LONGEST_PHRASE, PHRASE_USES, quoteOf, USES_ON_ITS_OWN, type HabitsInput,
} from "./bookHabits";
import { locate } from "./editorPassage";
import { readableText } from "./proseLens/readable";
import { findBookMatches } from "./search";

const find = (texts: string | string[], options: Partial<HabitsInput> = {}) =>
  findPhrases({ texts: [texts].flat(), names: new Set(), skipDialogue: true, ...options });
/** "let out a breath 4/1": the phrase, its uses and its chapters. */
const list = (...args: Parameters<typeof find>) => find(...args).map((p) => `${p.shown} ${p.uses.length}/${p.chapters}`);
/** `sentence` in `n` paragraphs, each with different words around it, so only it repeats. */
const times = (n: number, sentence: string, tag = "x") =>
  Array.from({ length: n }, (_, i) => `Before${tag}${i} ${sentence} after${tag}${i}.`).join("\n\n");

describe("repeated phrases", () => {
  it("are listed from 4 uses, with the chapters they're in", () => {
    expect(PHRASE_USES).toBe(4);
    expect(list(times(3, "let out a breath"))).toEqual([]);
    expect(list([times(3, "let out a breath"), "Nothing.", times(1, "let out a breath")])).toEqual(["let out a breath 4/2"]);
  });

  it("have 3 words at least, and 7 at most", () => {
    expect(list(times(4, "cold rain"))).toEqual([]);
    expect(list(times(4, "cold hard rain"))).toEqual(["cold hard rain 4/1"]);
    expect(LONGEST_PHRASE).toBe(7);
    expect(list(times(4, "out of the corner of her eye"))).toEqual(["out of the corner of her eye 4/1"]);
    // Longer still comes out as the pieces that fit.
    expect(list(times(4, "one red two blue three green four gold"))).toEqual([
      "one red two blue three green four 4/1", "red two blue three green four gold 4/1",
    ]);
  });

  it("count every possessive as one word, and show the most common", () => {
    const text = `${times(2, "shook her head")}\n\n${times(3, "shook his head", "y")}\n\n${times(1, "shook my head", "z")}`;
    const [phrase, ...rest] = find(text);
    expect(rest).toEqual([]);
    expect(phrase).toMatchObject({ key: "shook their head", shown: "shook his head", chapters: 1 });
    expect(phrase.uses).toHaveLength(6);
    // "Him" and "hers" aren't possessives before a noun.
    expect(list(`${times(3, "shook him hard")}\n\n${times(3, "shook her hard", "y")}`)).toEqual([]);
  });

  it("choose the spelling before the capitals", () => {
    // Two and two for "his", three for "her": his is still the most common.
    const text = ["Shook his head", "Shook his head", "shook his head", "shook his head", "shook her head", "shook her head", "shook her head"]
      .map((s, i) => (s[0] === "S" ? `${s} once${i}.` : `Then${i} ${s}.`)).join("\n\n");
    expect(list(text)).toEqual(["Shook his head 7/1"]);
  });

  it("need a word that is neither common nor a Story Guide name", () => {
    expect(list(times(5, "in the same way as before"))).toEqual(["in the same way as before 5/1"]);
    expect(list(times(5, "there was no one there"))).toEqual([]);
    expect(list(times(5, "and then he didn't"))).toEqual([]);
    expect(list(times(5, "said Mara Hale"))).toEqual(["said Mara Hale 5/1"]);
    expect(list(times(5, "said Mara Hale"), { names: new Set(["mara", "hale"]) })).toEqual([]);
    // However the apostrophe is typed, in the text or in the guide.
    expect(list(times(5, "it was O’Dell's"), { names: new Set(["o'dell"]) })).toEqual([]);
    expect(list(times(5, "it was Mara's lamp"), { names: new Set(["mara"]) })).toEqual(["it was Mara's lamp 5/1"]);
  });

  it("leave out a shorter phrase inside a longer one, unless it has 4 more uses", () => {
    expect(USES_ON_ITS_OWN).toBe(4);
    const long = times(4, "slowly let out a breath");
    expect(list(`${long}\n\n${times(3, "let out a breath", "y")}`)).toEqual(["slowly let out a breath 4/1"]);
    expect(list(`${long}\n\n${times(4, "let out a breath", "y")}`)).toEqual(["let out a breath 8/1", "slowly let out a breath 4/1"]);
  });

  it("come most used first, then longest, then in reading order", () => {
    expect(list(`${times(4, "cold hard rain")}\n\n${times(5, "wet black stones", "y")}\n\n${times(4, "long grey empty road", "z")}\n\n${times(4, "thin blue smoke", "w")}`))
      .toEqual(["wet black stones 5/1", "long grey empty road 4/1", "cold hard rain 4/1", "thin blue smoke 4/1"]);
  });

  it("ignore capitals and the kind of apostrophe", () => {
    expect(list("The captain's old hat. The captain’s old hat. THE CAPTAIN'S OLD HAT. The Captain’s old hat.")).toEqual(["The captain's old hat 4/1"]);
  });
});

describe("words in a row", () => {
  it("don't run on past the end of a sentence", () => {
    for (const end of [".", "!", "?", "…", ".”"]) {
      expect(list(Array(5).fill(`She heard rain${end} Falling hard now`).join(".\n\n")), end).toEqual(["She heard rain 5/1", "Falling hard now 5/1"]);
    }
    // A comma or a dash doesn't end one, and nor does an abbreviation.
    expect(list(times(4, "rain, falling—hard"))).toEqual(["rain falling hard 4/1"]);
    expect(list(times(4, "old Mr. Pell's hat"))).toEqual(["old Mr Pell's hat 4/1"]);
  });

  it("don't run on past a line, a heading or a scene break", () => {
    for (const between of ["\n", "\r\n", "\n\n", "\n***\n", "\n\n---\n\n", "\n\n#\n\n", "\n## Later\n"]) {
      expect(list(Array(5).fill(`cold rain${between}falling hard`).join("\n\n")), JSON.stringify(between)).toEqual([]);
    }
  });

  it("don't run on from one chapter to the next", () => {
    expect(list(Array(6).fill("cold rain falling hard").flatMap((s) => [s.slice(0, 9), s.slice(10)]))).toEqual([]);
  });

  it("don't join up either side of speech that's left out", () => {
    for (const speech of ["“Wait,”", '"Wait,"', "‘Wait,’", "'Wait,'", "“…”"]) {
      const text = Array(5).fill(`cold rain, ${speech} falling hard`).join("\n\n");
      expect(list(text), speech).toEqual([]);
    }
  });

  it("leave out what characters say unless asked, with either kind of quotation mark", () => {
    for (const [open, close] of ["“”", '""', "‘’", "''"]) {
      const text = times(4, `${open}Mind the wet paint,${close} called someone`);
      expect(list(text), open).toEqual([]);
      expect(list(text, { skipDialogue: false })[0], open).toMatch(/^Mind the wet paint/);
    }
    // A paragraph of a long speech opens its quotation mark and doesn't close it.
    expect(list(Array(5).fill("“I never liked the sea").join("\n\n"))).toEqual([]);
  });

  it("read links and emphasis as a reader does, and pass over comments", () => {
    expect(list(["let out a [[Breath]]", "let *out* a breath", "let out [[Air|a breath]]", "let out <!-- or in --> a **breath**"].map((s, i) => `Then${i} ${s} now${i}.`).join("\n\n")))
      .toEqual(["let out a breath 4/1"]);
    expect(list(times(5, "in [[Mara]]'s hand"), { names: new Set(["mara"]) })).toEqual(["in Mara's hand 5/1"]);
    expect(list(times(5, "in [[Mara]]'s"), { names: new Set(["mara"]) })).toEqual([]);
    expect(list(times(5, "three *old*er [[ferry|boat]]s"))).toEqual(["three older boats 5/1"]);
    expect(list(times(5, "[[Cold hard rain|someone]] waited"))).toEqual([]);
  });

  it("count overlapping uses in one line once", () => {
    // Seven words hold "again and again" three times, but only two that don't share a word.
    const [phrase] = find("Knock knock knock knock knock knock knock knock knock knock knock knock.");
    expect(phrase).toMatchObject({ key: "knock knock knock", chapters: 1 });
    expect(phrase.uses.map((u) => u.from)).toEqual([0, 18, 36, 54]);
    expect(find("Knock knock knock knock knock knock knock.")).toEqual([]);
  });

  it("find every use in one line", () => {
    const text = "He shook his head, she shook her head, they shook their head, and I shook my head.";
    const [phrase] = find(text);
    expect(phrase.uses.map((u) => text.slice(u.from, u.to))).toEqual(["shook his head", "shook her head", "shook their head", "shook my head"]);
  });
});

describe("opening a use", () => {
  /** What the editor would select for each use. */
  const opened = (text: string) => find(text)[0].uses.map((use) => {
    const { quote, occurrence } = quoteOf(text, use);
    const at = locate(text, quote, occurrence)!;
    return { quote, at: at[0], use };
  });

  it("selects that one of several the same", () => {
    const text = Array(4).fill("She let out a breath. He let out a breath too.").join("\n\n");
    const uses = opened(text);
    expect(uses).toHaveLength(8);
    for (const { quote, at, use } of uses) {
      expect(quote).toBe("let out a breath");
      expect(at).toBe(use.from);
    }
  });

  it("counts copies as Search does, even inside other words", () => {
    const text = "Outlet out a breather. Let out a breath, let out a breath. Outlet out a breather, let out a breath, let out a breath, let out a breath.";
    const matches = findBookMatches([{ id: "c", title: "One" } as never], new Map([["c", text]]), "let out a breath", true);
    for (const { quote, at, use } of opened(text)) {
      expect(at).toBe(use.from);
      if (quote === "let out a breath") expect(quoteOf(text, use).occurrence).toBe(matches.findIndex((m) => m.index === use.from));
    }
  });

  it("quotes the chapter's own characters, and all of a link", () => {
    const text = ["Mara’s *old* hat", "Mara's old hat", "[[Mara]]’s old hat", "[[Mara Hale|Mara]]'s **old** hat"].map((s, i) => `Then${i} ${s}, no${i}.`).join("\r\n\r\n");
    const uses = opened(text);
    expect(uses.map((u) => u.quote)).toEqual(["Mara’s *old* hat", "Mara's old hat", "[[Mara]]’s old hat", "[[Mara Hale|Mara]]'s **old** hat"]);
  });

  it("takes in the whole of a link it starts or ends in", () => {
    const text = Array.from({ length: 4 }, (_, i) => `Then${i} let out [[Air|a breath of]] cold${i}.`).join("\n\n");
    expect(opened(text).map((u) => u.quote)).toEqual(Array(4).fill("let out [[Air|a breath of]]"));
  });
});

describe("the words around a use", () => {
  const excerpt = (text: string, phrase: string) => {
    const from = text.indexOf(phrase);
    return excerptOf(readableText(text), { from, to: from + phrase.length });
  };

  it("stay on its line, cut between words", () => {
    expect(excerpt("One.\n\nShe let out a breath.\n\nTwo.", "let out a breath")).toEqual({ before: "She ", text: "let out a breath", after: "." });
    const { before, after } = excerpt(`${"early ".repeat(30)}let out a breath${" later".repeat(30)}`, "let out a breath");
    expect(before).toMatch(/^…(early )+$/);
    expect(after).toMatch(/^( later)+…$/);
    expect(before.length).toBeLessThan(60);
  });

  it("read as a reader sees them", () => {
    expect(excerpt("With [[Tom]], she *slowly* let out a breath for [[Mara|her sister]].", "let out a breath"))
      .toEqual({ before: "With Tom, she slowly ", text: "let out a breath", after: " for her sister." });
  });
});

describe("crowded words", () => {
  /** `length` words in all: each of `uses` as often as it says, among words that don't repeat. */
  let filler = 0;
  const chapter = (length: number, uses: Record<string, number> = {}) => {
    const words = Object.entries(uses).flatMap(([word, n]) => Array<string>(n).fill(word));
    while (words.length < length) words.push(`w${(filler++).toString(36).replace(/\d/g, (d) => "ghijklmnop"[+d])}q`);
    return `${words.join(" ")}.`;
  };
  const crowded = (texts: string[], options: Partial<HabitsInput> = {}) =>
    findCrowded({ texts, names: new Set(), skipDialogue: true, ...options })
      ?.map(({ chapter, words }) => `${chapter}: ${words.map((w) => `${w.shown} ${w.uses.length}/${w.elsewhere}`).join(", ")}`) ?? null;
  const rest = [chapter(1000), chapter(1000)];

  it("are there 6 times at least", () => {
    expect(CROWDED_USES).toBe(6);
    expect(crowded([chapter(1000, { river: 5 }), ...rest])).toEqual([]);
    expect(crowded([chapter(1000, { river: 6 }), ...rest])).toEqual(["0: river 6/0"]);
  });

  it("are there 4 times as often as in the rest of the book, for the chapter's length", () => {
    expect(CROWDED_TIMES).toBe(4);
    // 8 in 1,000 words against 4 in 2,000, and then 5.
    expect(crowded([chapter(1000, { river: 8 }), chapter(1000, { river: 4 }), chapter(1000)])).toEqual(["0: river 8/4"]);
    expect(crowded([chapter(1000, { river: 8 }), chapter(1000, { river: 5 }), chapter(1000)])).toEqual([]);
    // The same count in a chapter twice as long isn't.
    expect(crowded([chapter(2000, { river: 8 }), chapter(1000, { river: 4 }), chapter(1000)])).toEqual([]);
  });

  it("aren't looked for in a chapter under 500 words, which still counts as the rest of the book", () => {
    expect(CROWDED_LENGTH).toBe(500);
    expect(crowded([chapter(499, { river: 9 }), ...rest])).toEqual([]);
    expect(crowded([chapter(500, { river: 9 }), ...rest])).toEqual(["0: river 9/0"]);
    expect(crowded([chapter(1000, { river: 12 }), chapter(100, { river: 3 }), chapter(1000)])).toEqual(["0: river 12/3"]);
  });

  it("aren't looked for in a book with fewer than 3 chapters with text", () => {
    expect(CROWDED_CHAPTERS).toBe(3);
    const two = [chapter(1000, { river: 9 }), chapter(1000)];
    expect(crowded(two)).toBeNull();
    expect(crowded([...two, "", "# Part Two\n\n***\n\n<!-- later -->"])).toBeNull();
    expect(crowded([...two, "A line."])).toEqual(["0: river 9/0"]);
  });

  it("count every form as one word, and show the most common", () => {
    expect(crowded([chapter(1000, { looked: 4, look: 2, Looking: 1 }), chapter(1000, { looks: 1 }), chapter(1000)])).toEqual(["0: looked 7/1"]);
  });

  it("aren't common words or Story Guide names", () => {
    const text = chapter(1000, { there: 20, "didn't": 20, Mara: 20, "O’Dell's": 20 });
    expect(crowded([text, ...rest], { names: new Set(["mara", "o'dell"]) })).toEqual([]);
    // Nor what a link to one leaves behind.
    expect(crowded([chapter(1000, { "[[Mara]]'s": 20 }), ...rest], { names: new Set(["mara"]) })).toEqual([]);
  });

  it("come most used first, then the one the rest of the book uses less, then in reading order", () => {
    const texts = [chapter(1000, { river: 6, stone: 6, cloud: 7, lamp: 6 }), chapter(1000, { river: 1 }), chapter(1000)];
    expect(crowded(texts)).toEqual(["0: cloud 7/0, stone 6/0, lamp 6/0, river 6/1"]);
  });

  it("leave out speech from the counts and the lengths, unless asked", () => {
    const spoken = `“${chapter(600, { river: 9 })}”`;
    const text = `${chapter(400, { river: 6 })}\n\n${spoken}`;
    expect(crowded([text, ...rest])).toEqual(["0: river 6/0"]);
    expect(crowded([text, ...rest], { skipDialogue: false })).toEqual(["0: river 15/0"]);
    // 6 in the 400 words outside speech, against 7 in 2,000: 4 times as often. Not so in all 1,000 words.
    expect(crowded([`${chapter(400, { river: 6 })}\n\n“${chapter(600)}”`, chapter(1000, { river: 7 }), chapter(1000)])).toEqual(["0: river 6/7"]);
    // With nothing but speech elsewhere, there's nothing to compare with.
    expect(crowded([chapter(600, { river: 9 }), "“Yes.”", "“No.”"])).toEqual([]);
  });

  it("give every use, in order", () => {
    const text = `The river. ${chapter(600)}\n\nRivers, a [[river]] and *river* rivers; the River.`;
    const [{ words }] = findCrowded({ texts: [text, ...rest], names: new Set(), skipDialogue: true })!;
    expect(words[0].uses.map((u) => text.slice(u.from, u.to))).toEqual(["river", "Rivers", "river", "river", "rivers", "River"]);
  });
});

describe("openings and endings", () => {
  const ends = (...texts: string[]) => {
    const { openings, endings } = findEnds(texts);
    const show = (list: typeof openings) => list.map((e) => texts[e.chapter].slice(e.from, e.to));
    return { openings: show(openings), endings: show(endings) };
  };
  const alike = (...texts: string[]) => {
    const { openings, endings } = findEnds(texts);
    return { openings: openings.map((e) => e.alike), endings: endings.map((e) => e.alike) };
  };
  const speech = (text: string) => {
    const { openings, endings } = findEnds([text]);
    return [openings[0].speech, endings[0].speech];
  };

  it("are the first and last sentence of each chapter with text, in order", () => {
    expect(ends("It rained. Mara slept.\n\nThe bell rang. Nobody came.", "", "One line only"))
      .toEqual({ openings: ["It rained.", "One line only"], endings: ["Nobody came.", "One line only"] });
    expect(findEnds(["", "Rain."]).openings.map((e) => e.chapter)).toEqual([1]);
    expect(findEnds(["", "***"])).toEqual({ openings: [], endings: [] });
  });

  it("pass over headings, breaks, comments and markup", () => {
    expect(ends("# One\n\n<!-- start late -->\n\n*It rained.* Mara slept.\n\nThe bell **rang**.\n\n***\n\n<!-- end -->"))
      .toEqual({ openings: ["It rained."], endings: ["The bell **rang**."] });
  });

  it("stop at the end of a line", () => {
    expect(ends("Dear Mara\r\nIt rained\r\nand rained\r\n")).toEqual({ openings: ["Dear Mara"], endings: ["and rained"] });
  });

  it("are alike when the first two words, or the last two, are the same", () => {
    expect(ALIKE_WORDS).toBe(2);
    const texts = ["Mara woke early. She slept again.", "MARA woke late. The bell rang.", "Mara slept. Then she slept AGAIN!", "“Mara woke?” Nobody slept."];
    expect(alike(...texts)).toEqual({ openings: [[1, 3], [0, 3], [], [0, 1]], endings: [[2], [], [0], []] });
    // However it's marked up or its apostrophe is typed. Possessives stay different here.
    expect(alike("[[Mara]]’s lamp went out.", "Mara's *lamp* burned.", "His lamp burned.", "Her lamp burned.").openings).toEqual([[1], [0], [], []]);
  });

  it("compare a sentence of one word only with another like it", () => {
    expect(alike("Rain. It fell.", "Rain fell. It stopped.", "Rain! Again.").openings).toEqual([[2], [], [0]]);
  });

  it("say which open and close with speech, whatever Skip dialogue says", () => {
    for (const [open, close] of ["“”", '""', "‘’", "''"]) {
      expect(speech(`${open}Go,${close} she said. He went.`), open).toEqual([true, false]);
      expect(speech(`He turned. ${open}Go.${close}`), open).toEqual([false, true]);
    }
    expect(speech("*“Go.”*")).toEqual([true, true]);
    expect(speech("She said “go” and he went.")).toEqual([false, false]);
    const input = { texts: ["“Go.”"], names: new Set<string>() };
    expect(findHabits({ ...input, skipDialogue: true }).ends).toEqual(findHabits({ ...input, skipDialogue: false }).ends);
  });

  it("open at that sentence, even when an earlier one is the same", () => {
    const text = "No. He said no. No.\n\nThen the bell rang, and [[Mara]] came. No.";
    const { endings: [ending] } = findEnds([text]);
    const { quote, occurrence } = quoteOf(text, ending);
    expect(quote).toBe("No.");
    expect(locate(text, quote, occurrence)).toEqual([text.length - 3, text.length]);
    const linked = "[[Mara]] woke. Then nothing.";
    expect(quoteOf(linked, findEnds([linked]).openings[0])).toEqual({ quote: "[[Mara]] woke.", occurrence: 0 });
  });

  it("keep the end that matters of a long one", () => {
    const text = `Mara woke ${"and slept ".repeat(60)}until noon.`;
    const { openings: [opening], endings: [ending] } = findEnds([text]);
    expect(endExcerpt(readableText(text), opening)).toMatchObject({ before: "", text: "Mara woke", after: expect.stringMatching(/^ and slept.*…$/) });
    expect(endExcerpt(readableText(text), ending)).toMatchObject({ before: expect.stringMatching(/^….*slept $/), text: "until noon", after: "." });
  });
});

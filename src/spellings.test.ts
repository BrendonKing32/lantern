import { describe, expect, it } from "vitest";
import { isSpellingPair, spellingPair } from "../shared/spellings";
import { quoteOf } from "./bookHabits";
import { commoner, findSpellings, rarer, type SpellingsInput } from "./spellings";

const find = (texts: string | string[], options: Partial<SpellingsInput> = {}) =>
  findSpellings({ texts: [texts].flat(), names: new Set(), british: false, ...options });
/** "grey 2 / gray 1": the forms in order, with their uses. */
const list = (...args: Parameters<typeof find>) => find(...args).map(({ forms }) => forms.map((f) => `${f.shown} ${f.uses.length}`).join(" / "));
const written = (text: string, ...args: Parameters<typeof find>[1][]) =>
  find(text, ...args).flatMap((pair) => [rarer(pair), commoner(pair)].map((form) => form.uses.map(({ from, to }) => text.slice(from, to))));

describe("US and UK spelling", () => {
  it("lists a word only when the book has both", () => {
    expect(list("A grey sky. A grey sea.")).toEqual([]);
    expect(list(["A grey sky. A grey sea.", "A gray hat."])).toEqual(["gray 1 / grey 2"]);
    expect(find("A grey sky and a gray sea.")[0]).toMatchObject({ key: "gray\ngrey", kind: "usuk" });
  });

  it("puts the novel's English first", () => {
    expect(list("The grey and the gray, the colour and the color.", { british: true })).toEqual(["colour 1 / color 1", "grey 1 / gray 1"]);
    expect(list("The grey and the gray, the colour and the color.")).toEqual(["color 1 / colour 1", "gray 1 / grey 1"]);
  });

  it.each([
    ["-our and -or", "honour", "honor"],
    ["-ise and -ize", "realise", "realize"],
    ["-isation and -ization", "organisation", "organization"],
    ["-yse and -yze", "paralysed", "paralyzed"],
    ["-re and -er", "theatre", "theater"],
    ["-re with an ending", "centred", "centered"],
    ["-ring and -ering", "centring", "centering"],
    ["a doubled l before -ed", "travelled", "traveled"],
    ["a doubled l before -ing", "quarrelling", "quarreling"],
    ["a doubled l before -er", "traveller", "traveler"],
    ["the list", "ploughs", "plows"],
    ["the list, with an ending of its own", "manoeuvred", "maneuvered"],
  ])("knows %s", (_, uk, us) => {
    expect(list(`First ${uk}, then ${us}.`)).toEqual([`${us} 1 / ${uk} 1`]);
  });

  it("takes a word and its endings as one row, named by the word", () => {
    const [pair, ...rest] = find("Her colours ran. It was colourful, coloured, a colour. The color went.");
    expect(rest).toEqual([]);
    expect(pair.key).toBe("color\ncolour");
    expect(pair.forms.map((f) => `${f.shown} ${f.uses.length}`)).toEqual(["color 1", "colour 4"]);
    // Each use knows itself in the other spelling.
    expect(pair.forms[1].uses.map((use) => use.other)).toEqual(["colors", "colorful", "colored", "color"]);
    // With neither word itself in the book, the row is named as the book has it.
    const [travel] = find("The traveller slept. A traveler woke. A traveller left.");
    expect(travel.key).toBe("traveled\ntravelled");
    expect(travel.forms.map((f) => f.shown)).toEqual(["traveler", "traveller"]);
  });

  it.each([
    "four for", "tour tor", "pouring poring", "scoured scored", "your our or", "prise prize", "wise size", "metre meter", "metres meters",
    "practise practice", "licence license", "cheque check", "storey story", "filled filed", "called pulling puling", "unfilled unfiled",
    "analyses analyzes", "timbre timber", "livre liver", "draught draft", "tyre tire", "fourth forth",
  ])("leaves out words that only look alike: %s", (words) => {
    expect(list(words.split(" ").map((w) => `The ${w}.`).join(" "))).toEqual([]);
  });

  it("finds it inside a word with hyphens, and leaves a possessive off", () => {
    const text = "A grey-haired man. The gray's end. A colour-blind dog, the color’s.";
    expect(written(text)).toEqual([["colour"], ["color"], ["grey"], ["gray"]]);
  });

  it("leaves out names", () => {
    expect(list("The grey sea. He saw Dorian Gray and Mr. Gray. Gray slept.")).toEqual([]);
    expect(list("The harbour. They bombed Pearl Harbor.")).toEqual([]);
    // Known from the Story Guide, where no sentence has it in the middle.
    expect(list("The grey sea. Gray slept.", { names: new Set(["gray"]) })).toEqual([]);
    expect(list("The grey sea. Gray was the sky. GRAY!")).toEqual(["gray 2 / grey 1"]);
  });
});

describe("hyphens", () => {
  it("lists a word joined, hyphenated or as two", () => {
    expect(list("A goodbye. A good-bye.")).toEqual(["good-bye 1 / goodbye 1"]);
    expect(list("The bookcase, the bookcase and a book case.")).toEqual(["bookcase 2 / book case 1"]);
    expect(list("The living-room was cold. The living room.")).toEqual(["living room 1 / living-room 1"]);
    expect(find("A goodbye. A good-bye.")[0]).toMatchObject({ key: "good-bye\ngoodbye", kind: "hyphens" });
  });

  it("counts two words only if the book also joins or hyphenates them", () => {
    expect(list("A book case. A book case.")).toEqual([]);
  });

  it("pairs the one used most with each of the others when it has all three", () => {
    expect(list("A bookcase. A bookcase. A bookcase. A book-case. A book-case. A book case.")).toEqual(["bookcase 3 / book case 1", "bookcase 3 / book-case 2"]);
  });

  it("takes a plural with its singular", () => {
    const [pair, ...rest] = find("The good-byes, a good-bye, a goodbye and two goodbyes.");
    expect(rest).toEqual([]);
    expect(pair.key).toBe("good-bye\ngoodbye");
    expect(pair.forms[0].uses.map((use) => use.other)).toEqual(["goodbyes", "goodbye"]);
  });

  it.each([
    "everyday every day", "anyone any one", "maybe may be", "altogether all together", "already all ready", "into in to", "often of ten",
    "abroad a broad", "nowhere now here", "today to day", "whoever who ever", "runaway run away", "would-be would be", "recover re-cover",
    "yes y-yes", "Greenland green land", "belong be long",
  ])("leaves out words that mean something else apart: %s", (words) => {
    const [first, ...second] = words.split(" ");
    expect(list(`We saw ${first}, then. We saw ${second.join(" ")}, then.`)).toEqual([]);
  });

  it("still lists common words that are one word spelled apart", () => {
    expect(list("It lasts forever. It lasts for ever.")).toEqual(["for ever 1 / forever 1"]);
    expect(list("It is nowhere. It is no where.")).toEqual(["no where 1 / nowhere 1"]);
  });

  it("leaves out a hyphen that only joins two words before a noun", () => {
    expect(list("In the eighteenth century. An eighteenth-century house.")).toEqual([]);
    expect(list("In the eighteenth century. In the eighteenth-century, then.")).toEqual(["eighteenth century 1 / eighteenth-century 1"]);
  });

  it("doesn't join words across a line, a dash or punctuation", () => {
    expect(list("A bookcase. The book\ncase. A book, case. The book--case. The book—case.")).toEqual([]);
    expect(list("A goodbye. “Good-\nbye.” “Good-”")).toEqual([]);
  });
});

describe("accents", () => {
  it("lists the same letters with and without", () => {
    expect(list("The café. The café. A cafe.")).toEqual(["café 2 / cafe 1"]);
    expect(list("So naïve. So naive.")).toEqual(["naive 1 / naïve 1"]);
    expect(list("Zoë sat. She saw Zoe and Zoë.")).toEqual(["Zoë 2 / Zoe 1"]);
    expect(find("The café. A cafe.")[0]).toMatchObject({ key: "cafe\ncafé", kind: "accents" });
  });

  it("takes a plural with its singular, and a whole word with hyphens", () => {
    expect(list("The cafés, a café, two cafes.")).toEqual(["café 2 / cafe 1"]);
    expect(list("A tête-à-tête, a tete-a-tete.")).toEqual(["tete-a-tete 1 / tête-à-tête 1"]);
  });

  it.each(["résumé resume", "exposé expose", "père pere", "là la", "rosé rose", "pâté pate"])("leaves out words that only look alike: %s", (words) => {
    expect(list(words.split(" ").map((w) => `The ${w}.`).join(" "))).toEqual([]);
  });
});

describe("names", () => {
  const two = (a: string, b: string) => `Then ${a} came. Then ${a} left. Then ${b} slept.`;

  it.each([
    ["changed", "Katherine", "Katharine"], ["added", "Alison", "Allison"], ["added with its sound", "Thomson", "Thompson"], ["added at the end", "Clark", "Clarke"],
    ["swapped", "Micheal", "Michael"], ["changed in a short name", "Brian", "Bryan"],
  ])("lists two with one letter %s", (_, a, b) => {
    expect(list(two(a, b))).toEqual([`${a} 2 / ${b} 1`]);
    expect(find(two(a, b))[0].kind).toBe("names");
  });

  it.each([
    ["under 5 letters", "Anne", "Anna"], ["another first letter", "Holland", "Tolland"], ["a plural", "Weston", "Westons"],
    ["a nationality", "Persia", "Persian"], ["a man and men", "Englishman", "Englishmen"], ["two countries", "Iceland", "Ireland"], ["a letter that changes the sound", "Price", "Prince"],
    ["a man's and a woman's", "Francis", "Frances"], ["two letters", "Katherine", "Katarina"], ["two plurals", "Americans", "Americas"],
  ])("leaves out %s", (_, a, b) => {
    expect(list(two(a, b))).toEqual([]);
  });

  it("needs a capital in mid-sentence, always", () => {
    expect(list("Mister slept. Mistar woke.")).toEqual([]);
    expect(list(`${two("Marble", "Marbel")} The marble shone.`)).toEqual([]);
    expect(list(two("KATHERINE", "KATHARINE"))).toEqual([]);
  });

  it("leaves out two that are both in the Story Guide", () => {
    const text = two("Katherine", "Katharine");
    expect(list(text, { names: new Set(["katherine", "katharine"]) })).toEqual([]);
    expect(list(text, { names: new Set(["katherine"]) })).toHaveLength(1);
  });
});

describe("every kind", () => {
  it("leaves out code and web addresses", () => {
    const text = "A grey sky. `gray` https://gray.example/gray www.gray.example/x gray@example.com gray.com\n\n```\ngray\n```\n\n<!-- gray -->";
    expect(list(text)).toEqual([]);
  });

  it("reads links and emphasis, and passes over a word with markup inside", () => {
    const text = "The [[Hall|grey hall]] and *gray* walls. A g**ra**y one. Then [[Katherine]]'s hat, and Katharine's.";
    expect(written(text)).toEqual([["grey"], ["gray"], ["Katherine"], ["Katharine"]]);
    const [use] = find(text)[0].forms[1].uses;
    expect(quoteOf(text, use)).toEqual({ quote: "[[Hall|grey hall]]", occurrence: 0 });
  });

  it("marks uses in speech", () => {
    const [{ forms }] = find("“A gray day,” she said. The grey sea.");
    expect(forms.map((f) => f.uses.map((use) => use.speech))).toEqual([[true], [false]]);
  });

  it("puts those with the fewest uses of the rarer form first", () => {
    const text = `${"The grey sea. ".repeat(9)}A gray one. ${"The colour. ".repeat(5)}${"The color. ".repeat(3)}${"A theatre. ".repeat(2)}A theater.`;
    expect(list(text)).toEqual(["gray 1 / grey 9", "theater 1 / theatre 2", "color 3 / colour 5"]);
  });

  it("says where each use is", () => {
    const texts = ["It was gray.", "Nothing.\n\nIt was grey."];
    const [{ forms: [gray, grey] }] = find(texts);
    expect(gray.uses).toEqual([{ chapter: 0, from: 7, to: 11, other: "grey", speech: false }]);
    expect(grey.uses).toEqual([{ chapter: 1, from: 17, to: 21, other: "gray", speech: false }]);
  });

  it("gives keys the Worker accepts", () => {
    const keys = find(["The café, a cafe. A book-case, a book case. Then Katherine saw Katharine. L'été-là, l'ete-la. A grey, a gray."]).map(({ key }) => key);
    expect(keys.length).toBeGreaterThanOrEqual(4);
    for (const key of keys) expect(isSpellingPair(key), key).toBe(true);
    expect(spellingPair("grey", "gray")).toBe("gray\ngrey");
  });
});

it("compares a 150,000-word book in under 3 seconds", () => {
  // Words as varied as a novel's, with names, hyphens and speech among them.
  const syllables = ["ta", "ren", "mo", "lis", "ke", "dor", "van", "shi", "pel", "our", "ise", "gra"];
  const word = (n: number) => `${syllables[n % 12]}${syllables[Math.floor(n / 12) % 12]}${syllables[Math.floor(n / 144) % 12]}`;
  let seed = 7;
  const next = (max: number) => (seed = (seed * 48271) % 2147483647) % max;
  const sentence = () => {
    const words = Array.from({ length: 10 }, (_, i) => {
      const w = word(Math.min(next(1700), next(1700)));
      return i === 4 && next(3) === 0 ? w[0].toUpperCase() + w.slice(1) : i === 6 && next(4) === 0 ? `${w}-${word(next(200))}` : w;
    });
    return next(4) === 0 ? `“${words.join(" ")},” she said.` : `${words.join(" ")}.`;
  };
  const texts = Array.from({ length: 50 }, () => Array.from({ length: 300 }, sentence).join(" ").replace(/(.{400,500}\.) /g, "$1\n\n"));
  texts[0] += " The grey sea.";
  texts[49] += " The gray sea.";
  const start = performance.now();
  const pairs = find(texts);
  expect(performance.now() - start).toBeLessThan(3000);
  expect(pairs.some(({ key }) => key === "gray\ngrey")).toBe(true);
});

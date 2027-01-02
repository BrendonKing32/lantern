import { describe, expect, it } from "vitest";
import { look } from "../proseLensEditor";
import { DEFAULT_LENS_OPTIONS } from "../proseLensSettings";
import { ownEntryFor, ownWords } from "./ownWords";

const find = (text: string, own: string[], { skipDialogue = true, names = [] as string[] } = {}) =>
  look(text, { lens: ownWords, names: new Set(names), ignored: new Set(), own, options: { ...DEFAULT_LENS_OPTIONS, skipDialogue } });
const found = (...args: Parameters<typeof find>) => find(...args).map((f) => args[0].slice(f.from, f.to));

describe("my words", () => {
  it("finds nothing until there is a list", () => {
    expect(found("She just looked.", [])).toEqual([]);
  });

  it("finds a single word in all its forms, and in any case", () => {
    expect(found("Look, she looked. He was looking at her looks.", ["look"])).toEqual(["Look", "looked", "looking", "looks"]);
    expect(found("The glance, and glances.", ["glances"])).toEqual(["glance", "glances"]);
    expect(found("He comes, and says so. Coming, he said.", ["come", "say"])).toEqual(["comes", "says", "Coming"]);
  });

  it("finds a word only whole, and never inside another", () => {
    expect(found("The unjust justice was just.", ["just"])).toEqual(["just"]);
  });

  it("doesn't take one common word for another", () => {
    const text = "Here is her one, on a day as good as its own; it was off, or out of it.";
    expect(found(text, ["here"])).toEqual(["Here"]);
    expect(found(text, ["one"])).toEqual(["one"]);
    expect(found(text, ["as"])).toEqual(["as", "as"]);
    expect(found(text, ["its"])).toEqual(["its"]);
    expect(found(text, ["off"])).toEqual(["off"]);
  });

  it("finds a phrase as typed, in any case", () => {
    expect(found("A little rain. Of course, of  course she looked up, looking up.", ["a little", "of course", "look up"]))
      .toEqual(["A little", "Of course", "of  course"]);
  });

  it("never runs a phrase past a sentence or a line", () => {
    expect(found("There was a. Little Tom ran. It was a\nlittle one, and a\n\nlittle more. Mr. Hale came.", ["a little", "mr hale"])).toEqual(["Mr. Hale"]);
  });

  it("marks the longer where two overlap, and a phrase that repeats once for each", () => {
    expect(found("A little. The little boat was a little bit late.", ["little", "a little", "a little bit"])).toEqual(["A little", "little", "a little bit"]);
    expect(found("It was sort of a big deal.", ["sort of", "of a big deal"])).toEqual(["of a big deal"]);
    expect(found("Again and again and again.", ["again and again"])).toEqual(["Again and again"]);
  });

  it("matches straight and curly apostrophes", () => {
    for (const text of ["He didn't care.", "He didn’t care."]) {
      expect(found(text, ["didn't"])).toHaveLength(1);
      expect(found(text, ["didn't care"])).toHaveLength(1);
    }
    expect(found("Get ’em. Get 'em.", ["'em"])).toEqual(["em", "em"]);
  });

  it("marks the words a link or emphasis shows, where they were written", () => {
    const text = "[[Just|The judge]] saw [[Mara|a little girl]], a *little* lost. [just so](https://just.example)";
    const marks = find(text, ["just", "a little"]);
    expect(marks.map((f) => text.slice(f.from, f.to))).toEqual(["a little", "a *little", "just"]);
    expect(marks[0].from).toBe(text.indexOf("a little girl"));
  });

  it("marks Story Guide names, as the writer put them there", () => {
    expect(found("Mara and [[Mara]] came.", ["mara"], { names: ["mara"] })).toEqual(["Mara", "Mara"]);
  });

  it("skips dialogue only when asked to, and a phrase that is partly in it", () => {
    const text = "“Just go,” he said. It was just a “little” late.";
    expect(found(text, ["just", "a little"])).toEqual(["just"]);
    expect(found(text, ["just", "a little"], { skipDialogue: false })).toEqual(["Just", "just", "a “little"]);
  });

  it("still marks the word outside speech when the longer phrase is skipped", () => {
    expect(found("It was little “by little” done.", ["little", "little by little"])).toEqual(["little"]);
  });

  it("finds nothing in headings, code and comments", () => {
    expect(found("# Just one\n\n```\njust\n```\n\n<!-- just -->\n\nNo.", ["just"])).toEqual([]);
  });

  it("numbers each mark among its entry's, and counts the five used most", () => {
    const text = "Just look. He looked, just so. Somehow.";
    const marks = find(text, ["just", "look", "somehow"]);
    expect(marks.map((f) => f.note)).toEqual(["“just”, 1 of 2", "“look”, 1 of 2", "“look”, 2 of 2", "“just”, 2 of 2", "“somehow”, 1 of 1"]);
    expect(ownWords.tally!(marks.length, marks)).toBe("5 marked: just 2, look 2, somehow 1");
    const many = find("One two three four five six seven seven.", ["one", "two", "three", "four", "five", "six", "seven"]);
    expect(ownWords.tally!(many.length, many)).toBe("8 marked: seven 2, one 1, two 1, three 1, four 1 and 2 more");
  });

  it("gives each form its own entry when both are on the list", () => {
    expect(find("Look, looking, looked.", ["look", "looking"]).map((f) => f.entry)).toEqual(["look", "looking", "look"]);
    expect(ownEntryFor("looked", ["look"])).toBe("look");
    expect(ownEntryFor("lamp", ["look", "lamp oil"])).toBeUndefined();
  });
});

it("looks for 200 entries in a 10,000-word chapter in under 50 ms", () => {
  const paragraph = "She just looked at the long road, and “somehow,” a little later, it seemed to her that it was so.\n\n";
  const text = paragraph.repeat(500);
  const own = ["just", "look", "somehow", "a little", "at the long road", ...Array.from({ length: 195 }, (_, i) => (i % 2 ? `it was so${i}` : `word${i}`))];
  expect(own).toHaveLength(200);
  // The quickest of several, so a busy runner's pauses aren't measured.
  const times = Array.from({ length: 12 }, () => {
    const start = performance.now();
    expect(find(text, own).length).toBe(2_000);
    return performance.now() - start;
  });
  expect(Math.min(...times)).toBeLessThan(50);
});

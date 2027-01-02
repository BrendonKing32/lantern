import { describe, expect, it } from "vitest";
import type { GuideEntry } from "../../shared/types";
import { bibleWords } from "../../shared/wikilinks";
import { look } from "../proseLensEditor";
import { DEFAULT_LENS_OPTIONS } from "../proseLensSettings";
import { echoes, echoKey } from "./echoes";
import type { LensOptions } from "./types";

const find = (text: string, options: Partial<LensOptions> = {}, names: string[] = []) =>
  look(text, { lens: echoes, names: new Set(names), ignored: new Set(), options: { ...DEFAULT_LENS_OPTIONS, ...options } });
const notes = (...args: Parameters<typeof find>) => find(...args).map((f) => f.note);
const marked = (text: string, ...rest: [Partial<LensOptions>?, string[]?]) => find(text, ...rest).map((f) => text.slice(f.from, f.to));
/** `n` words that never echo. */
const gap = (n: number) => Array(n).fill("the").join(" ");

describe("echo keys", () => {
  it.each([
    "look looks looked looking", "run running runs", "carry carried carries carrying", "glass glasses glass's", "quiet quietly",
    "happy happily", "fall falls falling", "call called", "glance glanced glancing", "reply replies replied replying",
    "family families", "supply supplied supplying", "speed speeds speeding", "love loved lovingly", "box boxes", "house houses",
    "die died dies", "eye eyes", "try tried trying",
  ])("match for %s", (forms) => {
    expect(new Set(forms.split(" ").map(echoKey)).size).toBe(1);
  });

  it("keep short words whole", () => {
    for (const word of ["thing", "king", "need", "red", "string", "bus", "fly"]) expect(echoKey(word)).toBe(word);
  });
});

describe("echoes", () => {
  it("don't take the end of a word after a link, or either side of markup, for a word", () => {
    expect(marked("[[Mara]]'s hat and [[Tom]]’s coat, and [[ferry]]s")).toEqual([]);
    expect(marked("*un*usual and unusual")).toEqual(["un*usual", "unusual"]);
  });

  it("pass over Story Guide names however their apostrophes are typed", () => {
    for (const name of ["O’Dell", "O'Dell"]) {
      const names = [...bibleWords([{ name, aliases: [] } as unknown as GuideEntry])];
      expect(marked("O’Dell met O'Dell, and O’Dell’s dog", {}, names)).toEqual([]);
    }
  });

  it.each([30, 75, 150] as const)("reach exactly %i words", (echoDistance) => {
    expect(notes(`Glass ${gap(echoDistance)} glass.`, { echoDistance })).toEqual([
      `“Glass”, again in ${echoDistance} words`, `“glass”, ${echoDistance} words after the last`,
    ]);
    expect(notes(`Glass ${gap(echoDistance + 1)} glass.`, { echoDistance })).toEqual([]);
  });

  it("mark every use in a chain, each with its nearer gap", () => {
    expect(notes(`Lamp ${gap(9)} lamps ${gap(1)} lamp.`)).toEqual([
      "“Lamp”, again in 9 words", "“lamps”, again in 1 word", "“lamp”, 1 word after the last",
    ]);
    expect(notes("Cold, cold rain.")).toEqual(["“Cold”, twice running", "“cold”, twice running"]);
  });

  it("pass over common words, contractions and numbers", () => {
    expect(marked("He said he just didn't like it, and she said she just didn't like it. 12 of 12. That's it, that's that.")).toEqual([]);
  });

  it("pass over Story Guide names, possessive or not, and links", () => {
    expect(marked("Ash ran. Ash’s coat, Ash’s hat.", {}, ["ash"])).toEqual([]);
    expect(marked("[[Mara|the captain]] met the captain. [[Harbour]], harbour.")).toEqual([]);
  });

  it("don't cross a heading or scene break", () => {
    for (const between of ["***", "---", "#", "## Later"]) expect(marked(`The lamp.\n\n${between}\n\nThe lamp.`)).toEqual([]);
    // One inside code isn't a break.
    expect(marked("The lamp.\n\n```\n# one\n```\n\nThe lamp.")).toEqual(["lamp", "lamp"]);
    // The words before a break don't stop echoes after it.
    expect(marked("A lamp.\n\n***\n\nA lamp, a lamp.")).toEqual(["lamp", "lamp"]);
  });

  it("skip dialogue when asked, though its words still count towards the distance", () => {
    const text = "The lamp went out. “The lamp is out,” she said. The lamp was cold.";
    expect(find(text).map((f) => [f.from, f.note])).toEqual([
      [4, "“lamp”, again in 9 words"], [52, "“lamp”, 9 words after the last"],
    ]);
    expect(marked(text, { skipDialogue: false })).toEqual(["lamp", "lamp", "lamp"]);
  });

  it("leave a closing quote out of the mark", () => {
    expect(marked("‘A lamp’ and a lamp-", { skipDialogue: false })).toEqual(["lamp", "lamp"]);
  });

  it("leave an ignored word alone in all its forms", () => {
    const text = "She looked, looking cold, cold.";
    const input = { text, readable: text, dialogue: [], links: [], names: new Set<string>(), options: DEFAULT_LENS_OPTIONS };
    expect(echoes.find({ ...input, ignored: new Set(["looks"]), own: [] }).map((f) => f.word)).toEqual(["cold", "cold"]);
  });
});

it("reads a 10,000-word chapter quickly", () => {
  const text = "She crossed the long road and “felt nothing at all,” or so it seemed to her then.\n\n".repeat(625);
  const start = performance.now();
  expect(find(text).length).toBeGreaterThan(1_000);
  // Far above the 50 ms the spec allows a laptop, so a busy CI runner doesn't fail it.
  expect(performance.now() - start).toBeLessThan(1_000);
});

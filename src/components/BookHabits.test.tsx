import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { findHabits } from "../bookHabits";
import type { HabitsResults, KeptHabits } from "../bookHabitsKept";
import type { ChapterMeta } from "../../shared/types";
import { BookHabits, crowdedTally, echoToOpen, namesOf, speechLine, tallyOf } from "./BookHabits";

afterEach(() => vi.unstubAllGlobals());

const html = (kept: KeptHabits = { current: null }, chapters: ChapterMeta[] = []) => renderToStaticMarkup(
  <BookHabits projectId="p" chapters={chapters} entries={[]} offline onOpenQuote={() => {}} onOpenEcho={() => {}} kept={kept} />,
);
const storage = (saved: Record<string, string>) =>
  vi.stubGlobal("localStorage", { getItem: (k: string) => saved[k] ?? null, setItem: () => {} });

it("waits to be asked, and remembers Skip dialogue on this device", () => {
  const saved = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => saved.get(k) ?? null, setItem: () => {} });
  expect(html()).toContain("Look for habits");
  expect(html()).toMatch(/type="checkbox" checked=""/);
  expect(html()).not.toContain("Ignored");
  saved.set("lantern:bookHabits:skipDialogue", "false");
  saved.set("lantern-prose-ignored:p", '{"phrases":["shook their head"]}');
  expect(html()).not.toContain("checked");
  expect(html()).toContain("Mark again: shook their head");
});

it("names the chapters it couldn't read, and counts in words", () => {
  expect(namesOf(["One"])).toBe("“One”");
  expect(namesOf(["One", "Two", "Three"])).toBe("“One”, “Two” and “Three”");
  expect(namesOf(["One", "Two", "Three", "Four", "Five"])).toBe("“One”, “Two” and 3 other chapters");
  const use = { chapter: 0, from: 0, to: 1 };
  expect(tallyOf({ key: "k", shown: "k", uses: Array(19).fill(use), chapters: 12 })).toBe("19 times in 12 chapters");
  expect(tallyOf({ key: "k", shown: "k", uses: Array(4).fill(use), chapters: 1 })).toBe("4 times in 1 chapter");
});

describe("coming back to the results", () => {
  const river = "Then the river rose. ".repeat(130);
  const texts = [`Mara let out a breath. ${river}`, "“Go,” she said. She let out a breath.", "Mara let out a cry. He let out a breath. They let out a breath."];
  const results = (over: Partial<HabitsResults> = {}): KeptHabits => ({
    current: {
      book: { chapters: texts.map((_, i) => ({ id: `c${i}`, title: `Chapter ${i + 1}`, version: 1 })), texts },
      skipDialogue: true, habits: findHabits({ texts, names: new Set(), skipDialogue: true }), open: null, ends: "openings", top: null, ...over,
    },
  });
  const now = [0, 1].map((i) => ({ id: `c${i}`, title: `New name ${i + 1}`, version: 2 }) as ChapterMeta);

  it("shows them at once, with the same phrase open and the same list", () => {
    storage({});
    const page = html(results({ open: "let out a breath", ends: "endings" }), now);
    expect(page).toContain("Look again");
    expect(page).toMatch(/aria-expanded="true"[^>]*><span class="book-row-title">let out a breath/);
    expect(page).toContain("Closes like");
    expect(page).not.toContain("Opens like");
    // By the names chapters have now, or had if they're gone.
    expect(page).toContain("New name 1");
    expect(page).toContain("Chapter 3");
    expect(page).not.toContain("Chapter 1<");
  });

  it("counts again, without the old list, if Skip dialogue isn't as it was", () => {
    storage({ "lantern:bookHabits:skipDialogue": "false" });
    const page = html(results());
    expect(page).toContain("Counting…");
    expect(page).not.toContain("Crowded words");
  });

  it("offers to add a phrase to My words, unless it's there or too long for it", () => {
    storage({});
    expect(html(results())).toContain('aria-label="Add to My words: let out a breath"');
    storage({ "lantern-lens-words": '["let out a breath"]' });
    expect(html(results())).not.toContain("Add to My words: let out a breath");
    expect(html(results())).toContain("In My words");
    const long = results();
    long.current!.habits!.phrases[0].shown = "out of the corner of her";
    storage({});
    expect(html(long)).not.toContain("Add to My words: out of");
  });

  it("leaves out a word ignored in Echoes, in all its forms", () => {
    storage({});
    expect(html(results())).toContain("130 times here, none in the rest of the book");
    storage({ "lantern-prose-ignored:p": '{"echoes":["rivers","rose"]}' });
    expect(html(results())).toContain("Every crowded word is ignored in Echoes.");
  });
});

it("says how often a word is here and elsewhere", () => {
  const word = { key: "river", shown: "river", uses: Array(14).fill({ chapter: 0, from: 0, to: 1 }) };
  expect(crowdedTally({ ...word, elsewhere: 9 })).toBe("14 times here, 9 in the rest of the book");
  expect(crowdedTally({ ...word, elsewhere: 0 })).toBe("14 times here, none in the rest of the book");
});

it("says how many chapters open and close with speech", () => {
  const ends = (...speech: boolean[]) => speech.map((s, chapter) => ({ chapter, from: 0, to: 1, words: { from: 0, to: 1 }, alike: [], speech: s }));
  expect(speechLine(ends(true, true, false), ends(false, true, false))).toBe("2 of 3 chapters open with speech, and 1 closes with it.");
  expect(speechLine(ends(true, false), ends(true, true))).toBe("1 of 2 chapters opens with speech, and 2 close with it.");
  expect(speechLine(ends(false), ends(false))).toBe("No chapter opens with speech, and none close with it.");
});

describe("opening a crowded word", () => {
  const word = (text: string) => ({
    key: "river", shown: "river", elsewhere: 0,
    uses: [...text.matchAll(/river/g)].map((m) => ({ chapter: 0, from: m.index, to: m.index + 5 })),
  });
  const far = " and so on".repeat(60);

  it("goes to the first use Echoes marks", () => {
    storage({});
    const text = `A river.${far} The river, the river.`;
    expect(echoToOpen(text, word(text), [], [])).toEqual({ use: word(text).uses[1], note: null });
  });

  it("goes to the first use and says why when Echoes marks none", () => {
    storage({});
    const apart = `A river.${far} The river.`;
    expect(echoToOpen(apart, word(apart), [], [])).toEqual({
      use: word(apart).uses[0],
      note: "Echoes doesn't mark “river” here. It marks uses outside speech within 75 words of each other. Options in its bar can widen that.",
    });
    // Counted here with speech, which the lens skips.
    const spoken = "“The river,” she said. “The river.”";
    expect(echoToOpen(spoken, word(spoken), [], []).note).toContain("outside speech");
    storage({ "lantern:proseLens:options": '{"skipDialogue":false,"echoDistance":150}' });
    expect(echoToOpen(spoken, word(spoken), [], []).note).toBeNull();
    const further = `A river.${far} The river.`;
    expect(echoToOpen(further, word(further), [], []).note).toBe("Echoes doesn't mark “river” here. It marks uses within 150 words of each other.");
  });
});

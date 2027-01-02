import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SpellingChoice } from "../../shared/spellings";
import type { ChapterMeta } from "../../shared/types";
import type { SpellingsResults } from "../bookHabitsKept";
import { findSpellings } from "../spellings";
import { BookSpellings, choiceLine, groupPairs, pairLine } from "./BookSpellings";

let saved: SpellingChoice[] = [];
beforeEach(() => {
  saved = [];
  vi.stubGlobal("localStorage", { getItem: (k: string) => (k === "lantern-spellings:p" ? JSON.stringify(saved) : null), setItem: () => {} });
});
afterEach(() => vi.unstubAllGlobals());

const GREY = "gray\ngrey";
const find = (...texts: string[]) => findSpellings({ texts, names: new Set(), british: true });
const results = (texts: string[], over: Partial<SpellingsResults> = {}): SpellingsResults => ({
  book: { chapters: texts.map((_, i) => ({ id: `c${i}`, title: `Chapter ${i + 1}`, version: 1 })), texts }, pairs: find(...texts), open: null, top: null, ...over,
});
const html = (spellings: SpellingsResults | null = null) => renderToStaticMarkup(
  <BookSpellings projectId="p" chapters={[{ id: "c0", title: "New name", version: 1 } as ChapterMeta]} entries={[]} dialect="british" offline onOpenQuote={() => {}}
    kept={{ current: null, spellings }} />,
);
const TEXTS = ["The grey sea. The grey sky. “A gray day,” she said.", "The café. A cafe. A cafe."];

it("waits to be asked", () => {
  expect(html()).toContain("Look for spellings");
  expect(html()).not.toContain("To decide");
  expect(html()).not.toContain("Decided");
});

it("says how often each is used, and why they're a pair", () => {
  expect(find(...TEXTS).map(pairLine)).toEqual(["cafe 2 times, café 1 time. Accents.", "grey 2 times, gray 1 time. US and UK spelling."]);
  expect(pairLine(find("A good-bye, a goodbye.")[0])).toBe("good-bye 1 time, goodbye 1 time. Hyphens.");
  expect(pairLine(find("Then Katherine saw Katharine and Katherine.")[0])).toBe("Katherine 2 times, Katharine 1 time. Names.");
});

it("says what was chosen, as the book writes it when that's known", () => {
  expect(choiceLine({ pair: GREY, keep: "grey" })).toBe("grey, not gray");
  expect(choiceLine({ pair: GREY, keep: "gray" })).toBe("gray, not grey");
  expect(choiceLine({ pair: "cafe\ncafé", keep: null })).toBe("cafe or café");
  const [pair] = find("Then Katherine saw Katharine.");
  expect(choiceLine({ pair: pair.key, keep: "katherine" }, pair)).toBe("Katherine, not Katharine");
});

describe("groups", () => {
  const pairs = find(...TEXTS);
  const keys = (choices: SpellingChoice[], found = pairs) => {
    const { against, toDecide, decided } = groupPairs(found, choices);
    return [against.map((p) => p.key), toDecide.map((p) => p.key), decided.map((c) => c.pair)];
  };
  it("puts a pair against the choice while the other spelling is still used", () => {
    expect(keys([])).toEqual([[], ["cafe\ncafé", GREY], []]);
    expect(keys([{ pair: GREY, keep: "grey" }])).toEqual([[GREY], ["cafe\ncafé"], []]);
    expect(keys([{ pair: GREY, keep: "grey" }], [])).toEqual([[], [], [GREY]]);
  });
  it("takes one off the list when both are right", () => {
    expect(keys([{ pair: GREY, keep: null }])).toEqual([[], ["cafe\ncafé"], [GREY]]);
  });
});

it("lists the rarer form's uses first, with those in speech marked", () => {
  const page = html(results(TEXTS, { open: GREY }));
  expect(page).toContain("2 words spelled two ways.");
  expect(page).toContain("Keep grey");
  expect(page).toContain("Keep gray");
  expect(page).toContain("Both are right");
  expect(page.indexOf("<strong>gray</strong>")).toBeLessThan(page.indexOf("<strong>grey</strong>"));
  expect(page.match(/In speech/g)).toHaveLength(1);
  // By the name the chapter has now.
  expect(page).toContain("New name");
});

it("shows what was decided, and lists a slip from it", () => {
  saved = [{ pair: GREY, keep: "grey" }, { pair: "cafe\ncafé", keep: null }];
  const page = html(results(TEXTS, { open: GREY }));
  expect(page).toContain("Against your choice");
  expect(page).toContain("You keep grey, not gray.");
  expect(page).not.toContain("To decide");
  expect(page).toContain("Decided (1)");
  expect(page).toContain("Decide again: cafe or café");
  // The spelling not kept comes first, even when it's used more.
  saved = [{ pair: GREY, keep: "gray" }];
  const kept = html(results(TEXTS, { open: GREY }));
  expect(kept.indexOf("<strong>grey</strong>")).toBeLessThan(kept.indexOf("<strong>gray</strong>"));
  saved = [{ pair: "cafe\ncafé", keep: null }];
  expect(html(results(TEXTS.slice(1)))).toContain("Every word spelled two ways is decided.");
});

it("says when nothing is spelled two ways", () => {
  expect(html(results(["The grey sea."]))).toContain("No word is spelled two ways.");
});

it("lists 50 uses of one spelling, then offers the rest", () => {
  const page = html(results([`${"The grey sea.\n\n".repeat(60)}A gray one.`], { open: GREY }));
  expect(page.match(/<strong>grey<\/strong>/g)).toHaveLength(50);
  expect(page).toContain("Show all 60");
});

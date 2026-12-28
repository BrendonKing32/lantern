import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { BookHabits, namesOf, tallyOf } from "./BookHabits";

afterEach(() => vi.unstubAllGlobals());

const html = () => renderToStaticMarkup(<BookHabits projectId="p" chapters={[]} entries={[]} offline onOpenQuote={() => {}} />);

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

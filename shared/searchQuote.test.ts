import { describe, expect, it } from "vitest";
import { matchQuote, matchQuoteAt, nthIndexOf, occurrenceAt } from "./searchQuote";

describe("matchQuoteAt", () => {
  const cases: [string, number, number][] = [
    [`${"a".repeat(50)} lamp ${"b".repeat(50)}`, 51, 4], // a long line, cut both sides
    ["  She said no.  ", 11, 3], // a short line with spaces at its ends
    [`lamp ${"a".repeat(60)}`, 0, 4], // a match at the start of a line
    [`${"b".repeat(60)} lamp`, 61, 4], // and at its end
    ["…and the lamp went out…", 9, 4], // the writer's own ellipses, which the stretch drops
  ];

  it("gives the same quote as matchQuote, and where it starts on the line", () => {
    for (const [line, column, length] of cases) {
      const { quote, start } = matchQuoteAt(line, column, length);
      expect(quote).toBe(matchQuote(line, column, length));
      expect(line.slice(start, start + quote.length)).toBe(quote);
      expect(start).toBeLessThanOrEqual(column);
      expect(start + quote.length).toBeGreaterThanOrEqual(column + length);
    }
  });
});

describe("counting copies of a quote", () => {
  const text = '"No."\nShe turned away.\n"No."\nHe followed.\n"No."\nThe door shut.';
  const at = (n: number) => [...text.matchAll(/"No\."/g)][n].index!;

  it("counts the copies before a position", () => {
    expect([0, 1, 2].map((n) => occurrenceAt(text, '"No."', at(n)))).toEqual([0, 1, 2]);
    expect(occurrenceAt(text, '"No."', text.length)).toBe(3);
    expect(occurrenceAt(text, "", 10)).toBe(0);
  });

  it("finds the copy with each number, and -1 past the last", () => {
    expect([0, 1, 2].map((n) => nthIndexOf(text, '"No."', n))).toEqual([at(0), at(1), at(2)]);
    expect(nthIndexOf(text, '"No."', 3)).toBe(-1);
    expect(nthIndexOf(text, '"No."', -1)).toBe(-1);
    expect(nthIndexOf(text, "", 0)).toBe(-1);
  });

  it("counts overlapping copies, and finds them the same way", () => {
    expect(occurrenceAt("ha ha ha", "ha ha", 3)).toBe(1);
    expect(nthIndexOf("ha ha ha", "ha ha", 0)).toBe(0);
    expect(nthIndexOf("ha ha ha", "ha ha", 1)).toBe(3);
    expect(nthIndexOf("ha ha ha", "ha ha", 2)).toBe(-1);
  });
});

import { describe, expect, it } from "vitest";
import type { ChapterMeta } from "./types";
import { matchQuoteAt, occurrenceAt } from "./searchQuote";
import { matchExcerpt, searchPattern, textMatches } from "./textSearch";
import { findBookMatches, type SearchMatch } from "../src/search";

const found = (content: string, query: string, caseSensitive = false) =>
  [...textMatches(content, searchPattern(query, caseSensitive))].map(({ index, end }) => content.slice(index, end));

describe("matching", () => {
  it("ignores case beyond A to Z unless told not to", () => {
    expect(found("Élan, élan, ELAN", "élan")).toEqual(["Élan", "élan"]);
    expect(found("Élan, élan, ELAN", "élan", true)).toEqual(["élan"]);
  });

  it("takes every regular expression character literally", () => {
    for (const query of [".", "*", "+", "?", "^", "$", "{2}", "(", ")", "|", "[a]", "\\", "\\d", "-", "/", "a.c"]) {
      expect(found(`abc 12 ${query} aa`, query)).toEqual([query]);
    }
  });

  it("can stop early and be used again on another text", () => {
    const pattern = searchPattern("a");
    for (const match of textMatches("a a a", pattern)) { expect(match).toEqual({ index: 0, end: 1 }); break; }
    expect([...textMatches("a a", pattern)]).toHaveLength(2);
  });

  it("puts an excerpt on one line and marks where the text goes on", () => {
    expect(matchExcerpt("one\r\n\r\ntwo\tthree", { index: 7, end: 10 })).toBe("one two three");
    const long = `${"a".repeat(60)}key${"b".repeat(80)}`;
    expect(matchExcerpt(long, { index: 60, end: 63 })).toBe(`…${"a".repeat(55)}key${"b".repeat(75)}…`);
  });
});

// findBookMatches as it was before its matching moved here, kept to compare against.
function before(chapters: ChapterMeta[], contents: Map<string, string>, query: string, caseSensitive = false, limit = 500): SearchMatch[] {
  if (!query) return [];
  const matches: SearchMatch[] = [];
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(escaped, caseSensitive ? "gu" : "giu");
  for (const chapter of chapters) {
    const content = contents.get(chapter.id) ?? "";
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while (matches.length < limit && (match = pattern.exec(content)) !== null) {
      const index = match.index;
      const end = index + match[0].length;
      const left = Math.max(0, index - 55);
      const right = Math.min(content.length, end + 75);
      const lineStart = content.lastIndexOf("\n", index - 1) + 1;
      const next = content.indexOf("\n", end);
      const line = content.slice(lineStart, next === -1 ? content.length : next);
      const { quote, start } = matchQuoteAt(line, index - lineStart, end - index);
      matches.push({
        chapterId: chapter.id,
        chapterTitle: chapter.title,
        excerpt: `${left ? "…" : ""}${content.slice(left, right).replace(/\s+/g, " ")}${right < content.length ? "…" : ""}`,
        text: content.slice(index, end),
        quote,
        occurrence: occurrenceAt(content, quote, lineStart + start),
        index,
      });
    }
    if (matches.length >= limit) break;
  }
  return matches;
}

describe("chapter search", () => {
  const chapters = ["one", "two", "missing", "three"].map((id) => ({ id, title: `Chapter ${id}` }) as ChapterMeta);
  const prose = [
    "“No.”\nShe turned away from the lamp.\n“No.”\n\n***\n\nÉlan, élan and ha ha ha. 🗝️ The key (a+b) cost $5.",
    `${"The brass lamp stood by the other lamp, and no one lit it. ".repeat(12)}\n\tThe  LAMP   went out… `,
    "… lamp",
  ];
  const texts = (eol: string) => new Map(["one", "two", "three"].map((id, i) => [id, prose[i].replaceAll("\n", eol)]));

  it.each([["Unix", "\n"], ["Windows", "\r\n"], ["old Mac", "\r"]])("gives the same results as before with %s line endings", (_name, eol) => {
    const contents = texts(eol);
    let total = 0;
    for (const query of ["lamp", "Lamp", "no", "No.", "ha ha", "élan", "a+b", "$5", "…", " ", "🗝️", `.”${eol}`, "absent", ""]) {
      for (const caseSensitive of [false, true]) {
        for (const limit of [undefined, 0, 1, 7]) {
          const now = findBookMatches(chapters, contents, query, caseSensitive, limit);
          expect(now).toEqual(before(chapters, contents, query, caseSensitive, limit));
          total += now.length;
        }
      }
    }
    expect(total).toBeGreaterThan(500);
  });

  it("keeps the exact excerpt, quote and copy number of a match in text with Windows line endings", () => {
    const contents = new Map([["one", "“No.”\r\nShe turned.\r\n“No.”\r\n"]]);
    expect(findBookMatches([chapters[0]], contents, "no.")).toEqual([
      { chapterId: "one", chapterTitle: "Chapter one", excerpt: "“No.” She turned. “No.” ", text: "No.", quote: "“No.”", occurrence: 0, index: 1 },
      { chapterId: "one", chapterTitle: "Chapter one", excerpt: "“No.” She turned. “No.” ", text: "No.", quote: "“No.”", occurrence: 1, index: 21 },
    ]);
  });
});

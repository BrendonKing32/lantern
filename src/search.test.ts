import { describe, expect, it } from "vitest";
import type { ChapterMeta } from "../shared/types";
import { matchQuote } from "../shared/searchQuote";
import { findBookMatches, replaceBookText } from "./search";

const chapters: ChapterMeta[] = [
  { id: "one", project_id: "book", title: "First", synopsis: "", position: 0, word_count: 0, version: 0, updated_at: "", act_id: null, revision_status: "drafting" },
  { id: "two", project_id: "book", title: "Second", synopsis: "", position: 1, word_count: 0, version: 0, updated_at: "", act_id: null, revision_status: "drafting" },
];

describe("whole-book search", () => {
  it("finds literal matches in chapter order and gives each a context excerpt", () => {
    const found = findBookMatches(chapters, new Map([["one", "Mara met Mara."], ["two", "Mara left."]]), "Mara");
    expect(found.map(({ chapterTitle, text }) => [chapterTitle, text])).toEqual([
      ["First", "Mara"], ["First", "Mara"], ["Second", "Mara"],
    ]);
    expect(found[0].excerpt).toContain("Mara met Mara.");
  });

  it("supports case sensitivity and caps the result count", () => {
    expect(findBookMatches(chapters, new Map([["one", "mara Mara"]]), "Mara", true)).toHaveLength(1);
    expect(findBookMatches(chapters, new Map([["one", "x x x"]]), "x", false, 2)).toHaveLength(2);
  });

  it("does not interpret punctuation in the query as a pattern", () => {
    expect(findBookMatches(chapters, new Map([["one", "a+b aab"]]), "a+b")).toHaveLength(1);
  });

  it("replaces literal matches, honoring case and replacement characters", () => {
    expect(replaceBookText("Mara met mara.", "mara", "$&", false)).toEqual({
      content: "$& met $&.",
      count: 2,
    });
    expect(replaceBookText("Mara met mara.", "mara", "Mara", true)).toEqual({
      content: "Mara met Mara.",
      count: 1,
    });
  });

  it("does nothing for an empty query", () => {
    expect(replaceBookText("Keep this.", "", "changed")).toEqual({ content: "Keep this.", count: 0 });
  });
});

describe("the stretch a result selects", () => {
  const one = (content: string, query: string, caseSensitive = false) =>
    findBookMatches(chapters, new Map([["one", content]]), query, caseSensitive);

  it("gives each of three matches in a chapter its own quote containing it", () => {
    const content = [
      "The lamp on the hall table had gone out long before anyone thought to look for matches.",
      "She carried a second lamp up the stairs, counting the steps under her breath as she climbed.",
      "By dawn the brass lamp in the attic window was the only light left anywhere on the street.",
    ].join(" ");
    const found = one(content, "lamp");
    expect(found).toHaveLength(3);
    expect(new Set(found.map((m) => m.quote)).size).toBe(3);
    for (const m of found) {
      expect(m.quote).toContain("lamp");
      expect(content).toContain(m.quote);
    }
    expect(found[2].quote).toContain("brass lamp in the attic");
    expect(found.map((m) => m.text)).toEqual(["lamp", "lamp", "lamp"]);
  });

  it("never crosses a line break and keeps the line's own spacing and case", () => {
    const content = "Before the  LAMP\nthe  Lamp   burned low,\tand after\nlamp";
    const found = one(content, "lamp");
    expect(found.map((m) => m.quote)).toEqual([
      "Before the  LAMP",
      "the  Lamp   burned low,\tand after",
      "lamp",
    ]);
    for (const m of found) expect(m.quote).not.toContain("\n");
  });

  it("cuts 40 characters each side on a long line and trims the ends", () => {
    const left = "x".repeat(50);
    const right = "y".repeat(50);
    const [m] = one(`${left} lamp ${right}`, "lamp");
    expect(m.quote).toBe(`${"x".repeat(39)} lamp ${"y".repeat(39)}`);
  });

  it("handles a match at the start or end of a line, and a short line", () => {
    const content = `lamp ${"a".repeat(60)}\n${"b".repeat(60)} lamp\nA lamp.`;
    const found = one(content, "lamp");
    expect(found.map((m) => m.quote)).toEqual([
      `lamp ${"a".repeat(39)}`,
      `${"b".repeat(39)} lamp`,
      "A lamp.",
    ]);
  });

  it("numbers the copies of a stretch that repeats in the chapter", () => {
    const content = '"No."\nShe turned away.\n"No."\nHe followed.\n"No."\nThe door shut.';
    const found = one(content, "No.");
    expect(found.map((m) => m.quote)).toEqual(['"No."', '"No."', '"No."']);
    expect(found.map((m) => m.occurrence)).toEqual([0, 1, 2]);
  });

  it("gives different stretches copy 0, even when the word repeats", () => {
    const content = [
      "The lamp on the hall table had gone out long before anyone thought to look for matches.",
      "She carried a second lamp up the stairs, counting the steps under her breath as she climbed.",
      "By dawn the brass lamp in the attic window was the only light left anywhere on the street.",
    ].join("\n");
    expect(one(content, "lamp").map((m) => m.occurrence)).toEqual([0, 0, 0]);
  });

  it("counts copies of a stretch that a longer line contains", () => {
    // The short line's whole stretch also appears inside the long line before it.
    const content = 'He said "No." and left.\n"No."';
    const [, second] = one(content, "No.");
    expect(second.quote).toBe('"No."');
    expect(second.occurrence).toBe(1);
  });

  it("gives the same quote series search gives for the same line", () => {
    // From worker/seriesViews.test.ts: the first match in "Chapter f1" quotes "The lamp was lit.".
    const line = "The lamp was lit.";
    expect(matchQuote(line, 4, 4)).toBe("The lamp was lit.");
    expect(one(`${line}\nNo light here.`, "lamp")[0].quote).toBe("The lamp was lit.");
    // A line longer than the stretch on both sides, as lineExcerpt(m, 40, 40) cut it.
    const long = `${"a".repeat(45)} lamp ${"b".repeat(45)}`;
    const series = `…${long.slice(6, 6 + 40 + 4 + 40)}…`.replace(/^…|…$/g, "").trim();
    expect(matchQuote(long, 46, 4)).toBe(series);
    expect(one(long, "lamp")[0].quote).toBe(series);
  });
});

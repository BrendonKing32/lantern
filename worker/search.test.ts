import { describe, expect, it } from "vitest";
import type { ChapterMeta } from "../shared/types";
import { lineMatches } from "./search";

// Where each line match sits in the chapter text, for series search's copy numbers.

const chapter = { id: "c1", title: "One" } as ChapterMeta;

describe("lineMatches", () => {
  it("gives each match its line's start in the chapter text", () => {
    const content = "The lamp was lit.\n\nNo lamp here.\r\nA lamp, a LAMP.";
    const { matches } = lineMatches([{ chapter, number: 1, content }], "lamp", false);
    expect(matches.map((m) => [m.line, m.column, m.offset])).toEqual([[1, 4, 0], [3, 3, 19], [4, 2, 34], [4, 10, 34]]);
    for (const m of matches) {
      expect(m.text).toBe(content);
      expect(content.slice(m.offset + m.column, m.offset + m.column + m.length).toLowerCase()).toBe("lamp");
    }
  });

  it("keeps the line's start when it skips matches an earlier page returned", () => {
    const content = "lamp\nlamp\nlamp";
    const { matches } = lineMatches([{ chapter, number: 1, content }], "lamp", true, 50, 2);
    expect(matches.map((m) => [m.line, m.offset])).toEqual([[3, 10]]);
  });
});

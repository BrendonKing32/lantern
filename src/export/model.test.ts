import { describe, expect, it } from "vitest";
import { parseChapter, plain } from "./model";

describe("underline formatting", () => {
  it("parses paired underline tags with nested Markdown styles", () => {
    const blocks = parseChapter("", "A <u>**quiet** *night* ~~ends~~</u>.").blocks;
    expect(blocks).toEqual([{
      kind: "para",
      style: undefined,
      runs: [
        { text: "A " },
        { text: "quiet", bold: true, underline: true },
        { text: " ", underline: true },
        { text: "night", italic: true, underline: true },
        { text: " ", underline: true },
        { text: "ends", strike: true, underline: true },
        { text: "." },
      ],
    }]);
  });

  it("handles nested underline tags and underline inside emphasis", () => {
    const [block] = parseChapter("", "*<u>one <u>two</u> three</u>*").blocks;
    if (block.kind === "break") throw new Error("Expected prose");
    expect(plain(block.runs)).toBe("one two three");
    expect(block.runs.every((r) => r.underline && r.italic)).toBe(true);
  });

  it("keeps unpaired tags, HTML attributes and code literal", () => {
    for (const text of ["<u>unclosed", '<u onclick="alert(1)">text</u>', "`<u>code</u>`", "<script>alert(1)</script>"]) {
      const [block] = parseChapter("", text).blocks;
      if (block.kind === "break") throw new Error("Expected prose");
      expect(block.runs.some((r) => r.underline)).toBe(false);
      expect(plain(block.runs)).toBe(text.startsWith("`") ? text.slice(1, -1) : text);
    }
  });
});

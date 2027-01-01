import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BUILT_IN_STARTERS, builtInOutline, outlineCounts } from "./starters";

describe("built-in starters", () => {
  it("use the titles and questions in the spec, word for word", () => {
    const spec = readFileSync("docs/design/outline-starters.md", "utf8");
    for (const starter of BUILT_IN_STARTERS) {
      const table = ["| Act | Cards |", "|---|---|", ...starter.acts.map(({ title, cards }) =>
        `| ${title} | ${cards.map(([card, question]) => `**${card}**: ${question}`).join(" · ")} |`)];
      expect(spec).toContain(`**${starter.name}**\n\n${table.join("\n")}\n`);
    }
  });

  it("give each act one chapter holding its cards", () => {
    const outline = builtInOutline("journey")!;
    expect(outline.acts).toEqual(["Leaving", "Away", "Returning"]);
    expect(outline.chapters.map((c) => [c.title, c.act, c.cards.length])).toEqual([
      ["Chapter 1", 0, 4], ["Chapter 2", 1, 3], ["Chapter 3", 2, 3],
    ]);
    expect(builtInOutline("save-the-day")).toBeNull();
    expect(builtInOutline(undefined)).toBeNull();
  });
});

describe("the line on what will be made", () => {
  it("counts what the starter holds", () => {
    for (const { id } of BUILT_IN_STARTERS) {
      expect(outlineCounts(builtInOutline(id)!)).toBe("3 acts, 3 chapters and 10 scene cards.");
    }
  });

  it("follows the outline, with one of a thing in the singular", () => {
    const card = { title: "A", summary: "" };
    expect(outlineCounts({ acts: ["One"], chapters: [{ title: "Chapter 1", act: 0, cards: [card] }] }))
      .toBe("1 act, 1 chapter and 1 scene card.");
    expect(outlineCounts({ acts: [], chapters: [{ title: "Chapter 1", act: null, cards: [card, card] }, { title: "Chapter 2", act: null, cards: [] }] }))
      .toBe("0 acts, 2 chapters and 2 scene cards.");
  });
});

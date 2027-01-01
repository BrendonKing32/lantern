import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { aboutWords, BUILT_IN_STARTERS, builtInOutline, novelOutline, outlineCounts, shapeCounts, type NovelShape } from "./starters";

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
      .toBe("2 chapters and 2 scene cards.");
  });

  it("says only what the shelf knows of a novel", () => {
    expect(shapeCounts(1234)).toBe("1,234 chapters in the same acts, with a scene card for each scene.");
    expect(shapeCounts(1)).toBe("1 chapter in the same acts, with a scene card for each scene.");
    expect(shapeCounts(0)).toBe(shapeCounts(1));
  });
});

describe("the shape of a novel", () => {
  const passage = (words: number, title?: string, pov = "") => ({ words, card: title === undefined ? null : { title, pov } });
  const shape = (passages: NovelShape["chapters"][number]["passages"], title = "The Salt Road"): NovelShape =>
    ({ title, acts: [], chapters: [{ act_id: null, passages }] });
  const summaries = (...args: Parameters<typeof novelOutline>) => novelOutline(...args).chapters.flatMap((c) => c.cards.map((card) => card.summary));

  it("keeps the acts, and puts numbered chapters and cards in them", () => {
    expect(novelOutline({
      title: "The Salt Road",
      acts: [{ id: "a", title: "Out" }, { id: "b", title: "Back" }],
      chapters: [
        { act_id: null, passages: [passage(1000)] },
        { act_id: "a", passages: [passage(1000), passage(2000)] },
        { act_id: "b", passages: [] },
        { act_id: "gone", passages: [passage(1000)] },
      ],
    })).toEqual({
      acts: ["Out", "Back"],
      chapters: [
        { title: "Chapter 1", act: null, cards: [{ title: "Scene 1", summary: "In The Salt Road: about 1,000 words." }] },
        { title: "Chapter 2", act: 0, cards: [
          { title: "Scene 1", summary: "In The Salt Road: about 1,000 words." },
          { title: "Scene 2", summary: "In The Salt Road: about 2,000 words." },
        ] },
        { title: "Chapter 3", act: 1, cards: [] },
        { title: "Chapter 4", act: null, cards: [{ title: "Scene 1", summary: "In The Salt Road: about 1,000 words." }] },
      ],
    });
  });

  it("says what each card said, as far as it said anything", () => {
    expect(summaries(shape([
      passage(1849, "The ferry", "Mara"), passage(1849, "The ferry"), passage(1849, " ", "Mara"), passage(1849, "", ""), passage(1849),
    ]))).toEqual([
      "In The Salt Road: The ferry, about 1,850 words, Mara's point of view.",
      "In The Salt Road: The ferry, about 1,850 words.",
      "In The Salt Road: about 1,850 words, Mara's point of view.",
      "In The Salt Road: about 1,850 words.",
      "In The Salt Road: about 1,850 words.",
    ]);
  });

  it("gives only the length when asked", () => {
    expect(summaries(shape([passage(1849, "The ferry", "Mara"), passage(7)]), true)).toEqual(["About 1,850 words.", "Fewer than 25 words."]);
  });

  it("rounds to the nearest 50, and never to nothing", () => {
    expect([1, 24, 25, 74, 75, 1824, 1825].map(aboutWords)).toEqual([
      "fewer than 25 words", "fewer than 25 words", "about 50 words", "about 50 words", "about 100 words", "about 1,800 words", "about 1,850 words",
    ]);
  });

  it("makes no card for a passage without words, and numbers the rest on", () => {
    expect(novelOutline(shape([passage(0), passage(100), passage(0, "Empty"), passage(200)])).chapters[0].cards).toEqual([
      { title: "Scene 1", summary: "In The Salt Road: about 100 words." },
      { title: "Scene 2", summary: "In The Salt Road: about 200 words." },
    ]);
  });

  it("gives a novel with no chapters left one to write in", () => {
    expect(novelOutline({ title: "Gone", acts: [{ id: "a", title: "Out" }], chapters: [] }))
      .toEqual({ acts: ["Out"], chapters: [{ title: "Chapter 1", act: null, cards: [] }] });
  });

  it("shortens long names, keeps the length, and fits what a card can hold", () => {
    const [summary] = summaries(shape([passage(1850, "t".repeat(5000), "p".repeat(5000))], "n".repeat(5000)));
    expect(summary).toBe(`In ${"n".repeat(199)}…: ${"t".repeat(199)}…, about 1,850 words, ${"p".repeat(119)}…'s point of view.`);
    expect(summary.length).toBeLessThan(2000);
    // An emoji is two characters to JavaScript; half of one isn't text.
    expect(summaries(shape([passage(1850, `${"t".repeat(198)}🌊🌊`)]))[0]).toContain(`: ${"t".repeat(198)}…, about`);
    expect(summaries(shape([passage(1850, "The\n  ferry")]))[0]).toBe("In The Salt Road: The ferry, about 1,850 words.");
  });
});

import { strToU8, zipSync } from "fflate";
import { marked } from "marked";
import { describe, expect, it } from "vitest";
import { markdownZip } from "../export";
import {
  chapterToFrontMatter, defaultRule, frontMatterToChapter, ImportFileError, mergeWithPrevious, planFor, planStats,
  rename, renameAct, splitAt, splitOptions, MAX_CHAPTER_BYTES, MAX_IMPORT_CHAPTERS, type ImportPlan,
} from ".";
import { parseMarkdown } from "./markdown";
import { readImportFile } from "./read";
import { escapeMarkdown, isSceneBreak } from "./split";
import { parseText } from "./text";

const file = (name: string, text: string) => readImportFile(name, strToU8(text));
const shape = (plan: ImportPlan) => plan.acts.map((act) => [act.title, act.chapters.map((c) => c.title)]);
const prose = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(" ");

/** What a reader sees: the rendered HTML's text. */
function rendered(markdown: string): string {
  const html = marked.parse(markdown, { async: false }) as string;
  return html.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"").replace(/&#39;/g, "'").trim();
}

describe("import: split rules", () => {
  const book = [
    "# Part One", "", "## The Harbour", "", "Mara waited.", "", "## The Lamp", "", "It was lit.",
    "", "# Part Two", "", "## The Storm", "", "### A scene heading", "", "Rain.",
  ].join("\n");

  it("splits at a heading level, with the level above as acts", () => {
    const parsed = parseMarkdown(book, "Lamp.md");
    expect(shape(planFor(parsed, { kind: "heading", level: 2 }))).toEqual([
      ["Part One", ["The Harbour", "The Lamp"]],
      ["Part Two", ["The Storm"]],
    ]);
    const storm = planFor(parsed, { kind: "heading", level: 2 }).acts[1].chapters[0];
    expect(storm.content).toBe("### A scene heading\n\nRain.");
    expect(shape(planFor(parsed, { kind: "heading", level: 1 }))).toEqual([
      ["", ["Part One", "Part Two"]],
    ]);
  });

  it("picks the first rule that finds two or more chapters", () => {
    expect(defaultRule(parseMarkdown(book, "Lamp.md"))).toEqual({ kind: "heading", level: 1 });
    const oneTitle = "# The Lamplighter\n\n## One\n\nA.\n\n## Two\n\nB.";
    const parsed = parseMarkdown(oneTitle, "x.md");
    expect(parsed.title).toBe("The Lamplighter");
    expect(defaultRule(parsed)).toEqual({ kind: "heading", level: 2 });
    expect(shape(planFor(parsed))).toEqual([["", ["One", "Two"]]]);
    expect(defaultRule(parseText("Just one paragraph.", "a.txt"))).toEqual({ kind: "none" });
    expect(splitOptions(parsed).map((o) => [o.rule.kind, o.chapters])).toEqual([["heading", 2], ["none", 1]]);
  });

  it("finds chapter lines, with Part and Book lines as acts", () => {
    const text = "Part One\n\nChapter 1\n\nShe woke.\n\nChapter 2\n\nShe left.\n\nPart Two\n\nXII\n\nLater.\n\nEpilogue\n\nThe end.";
    const plan = planFor(parseText(text, "book.txt"));
    expect(shape(plan)).toEqual([["Part One", ["Chapter 1", "Chapter 2"]], ["Part Two", ["XII", "Epilogue"]]]);
    expect(plan.acts[0].chapters[1].content).toBe("She left.");
  });

  it("splits at page breaks, titling a chapter by a short first line", () => {
    const text = "Arrival\n\nThe boat came in.\f" + `${prose(20)} and a much longer first line that is not a title at all.\n\nMore.`;
    const plan = planFor(parseText(text, "book.txt"), { kind: "page-breaks" });
    expect(shape(plan)).toEqual([["", ["Arrival", "Chapter 2"]]]);
    expect(plan.acts[0].chapters[0].content).toBe("The boat came in.");
  });

  it("keeps front matter in the plan, left out, and keeps a prose opening as a chapter", () => {
    const withFront = planFor(parseMarkdown("Copyright © 2026 Jo Writer\n\nFor my mother\n\n## One\n\nA.\n\n## Two\n\nB.", "x.md"));
    expect(withFront.frontMatter).toEqual([{ title: "Front matter", content: "Copyright © 2026 Jo Writer\n\nFor my mother" }]);
    expect(shape(withFront)).toEqual([["", ["One", "Two"]]]);
    const withOpening = planFor(parseMarkdown(`${prose(80)}\n\n## One\n\nA.\n\n## Two\n\nB.`, "x.md"));
    expect(withOpening.frontMatter).toEqual([]);
    expect(shape(withOpening)).toEqual([["", ["Untitled chapter", "One", "Two"]]]);
  });
});

describe("import: text exactly as written", () => {
  it("escapes plain text so it renders as typed", () => {
    for (const line of ["2 * 3 = 6, and 4 * 5", "_init_ and __dunder__", "[[not a link]] and [brackets]",
      "# not a heading", "> not a quote", "- not a list", "1. not a list", "a \\ backslash and `ticks`", "<b>not bold</b>"]) {
      expect(rendered(escapeMarkdown(line))).toBe(line);
    }
    const plan = planFor(parseText("Chapter 1\n\nShe said *hi* to [[Mara]].\n\nChapter 2\n\nBye.", "a.txt"));
    expect(rendered(plan.acts[0].chapters[0].content)).toBe("She said *hi* to [[Mara]].");
  });

  it("turns scene-break lines into *** in text, and leaves Markdown alone", () => {
    for (const line of ["* * *", "#", "~~~", "◆", "***", "- - -", "  *  "]) expect(isSceneBreak(line)).toBe(true);
    for (const line of ["", "A", "* not a break", "—Hello"]) expect(isSceneBreak(line)).toBe(false);
    const text = planFor(parseText("One.\n\n* * *\n\nTwo.\n\n◆\n\nThree.", "a.txt"));
    expect(text.acts[0].chapters[0].content).toBe("One.\n\n***\n\nTwo.\n\n***\n\nThree.");
    const md = planFor(parseMarkdown("One.\n\n#\n\nTwo *italic* and [[Mara]].\n\n---\n\nThree.", "a.md"));
    expect(md.acts[0].chapters[0].content).toBe("One.\n\n#\n\nTwo *italic* and [[Mara]].\n\n---\n\nThree.");
  });

  it("reads text paragraphs by blank lines, or by lines when there are none", () => {
    expect(planFor(parseText("One\ntwo\n\nThree", "a.txt")).acts[0].chapters[0].content).toBe("One\ntwo\n\nThree");
    expect(planFor(parseText("One\nTwo\r\nThree", "a.txt")).acts[0].chapters[0].content).toBe("One\n\nTwo\n\nThree");
  });
});

describe("import: zips", () => {
  it("round-trips Lantern's Markdown export, acts and exact titles included", () => {
    const texts = [
      { title: "Mara's Return", content: "She came *back*.\n\n***\n\n[[Mara]] smiled.", part: "Part One: Ashes" },
      { title: "Café Nights", content: "Coffee." },
      { title: "The Storm", content: "Rain.", part: "Part Two" },
    ];
    const plan = planFor(readImportFile("The Lamplighter.zip", markdownZip("The Lamplighter", texts)));
    expect(plan.title).toBe("The Lamplighter");
    expect(shape(plan)).toEqual([["Part One: Ashes", ["Mara's Return", "Café Nights"]], ["Part Two", ["The Storm"]]]);
    expect(plan.acts.flatMap((a) => a.chapters.map((c) => c.content))).toEqual(texts.map((t) => t.content));
  });

  it("reads any other zip as one chapter per Markdown file, in name order", () => {
    const zip = zipSync({ "draft/02 Second.md": strToU8("Two."), "draft/01 First.md": strToU8("One.\n"), "draft/cover.png": new Uint8Array([1]) });
    const plan = planFor(readImportFile("draft.zip", zip));
    expect(shape(plan)).toEqual([["", ["First", "Second"]]]);
    expect(plan.acts[0].chapters[0].content).toBe("One.");
  });

  it("explains files it can't read", () => {
    expect(() => file("old.doc", "x")).toThrow(ImportFileError);
    expect(() => file("old.doc", "x")).toThrow(/save it as \.docx/);
    expect(() => file("image.png", "x")).toThrow(/can import/);
    expect(() => readImportFile("broken.zip", strToU8("not a zip"))).toThrow(/couldn't be opened/);
  });
});

describe("import: preview operations and limits", () => {
  const plan = planFor(parseMarkdown("## One\n\nFirst para.\n\nSecond para.\n\n## Two\n\nThird.", "x.md"));

  it("merges and splits without losing a character", () => {
    const merged = mergeWithPrevious(plan, { act: 0, chapter: 1 });
    expect(shape(merged)).toEqual([["", ["One"]]]);
    const content = merged.acts[0].chapters[0].content;
    expect(content).toBe("First para.\n\nSecond para.\n\nThird.");
    const back = splitAt(merged, { act: 0, chapter: 0 }, content.indexOf("Third."), "Two");
    expect(back).toEqual(plan);
    expect(mergeWithPrevious(plan, { act: 0, chapter: 0 })).toBe(plan);
  });

  it("merges the first chapter of an act into the previous act's last chapter", () => {
    const acts = planFor(parseMarkdown("# A\n\n## One\n\nx\n\n# B\n\n## Two\n\ny", "x.md"), { kind: "heading", level: 2 });
    expect(mergeWithPrevious(acts, { act: 1, chapter: 0 }).acts.map((a) => a.chapters.map((c) => c.content))).toEqual([["x\n\ny"], []]);
  });

  it("renames chapters and acts, and moves pieces between front matter and chapters", () => {
    expect(rename(plan, { act: 0, chapter: 0 }, "Uno").acts[0].chapters[0].title).toBe("Uno");
    expect(renameAct(plan, 0, "Book One").acts[0].title).toBe("Book One");
    const out = chapterToFrontMatter(plan, { act: 0, chapter: 0 });
    expect(shape(out)).toEqual([["", ["Two"]]]);
    expect(frontMatterToChapter(out, 0)).toEqual(plan);
  });

  it("counts words and flags each limit", () => {
    expect(planStats(plan)).toMatchObject({ chapters: 2, words: 5, ok: true });
    const many: ImportPlan = { ...plan, acts: [{ title: "", chapters: Array.from({ length: MAX_IMPORT_CHAPTERS + 1 }, (_, i) => ({ title: `${i}`, content: "x" })) }] };
    expect(planStats(many)).toMatchObject({ tooManyChapters: true, ok: false });
    const big = "x".repeat(MAX_CHAPTER_BYTES + 1);
    expect(planStats({ ...plan, acts: [{ title: "", chapters: [{ title: "Big", content: big }] }] }))
      .toMatchObject({ largeChapters: [{ act: 0, chapter: 0 }], ok: false });
    const huge = Array.from({ length: 5 }, (_, i) => ({ title: `${i}`, content: "y".repeat(4.5 * 1024 * 1024) }));
    expect(planStats({ ...plan, acts: [{ title: "", chapters: huge }] })).toMatchObject({ tooLarge: true, ok: false });
    expect(planStats({ ...plan, acts: [{ title: "", chapters: [] }] }).ok).toBe(false);
  });
});

describe("import: the request the preview sends", () => {
  it("sends chapters but not front matter left out, and drops empty acts", async () => {
    const { importRequest, paragraphStarts } = await import("./request");
    const plan = planFor(parseMarkdown("Copyright 2026\n\n# A\n\n## One\n\nFirst.\n\nSecond.\n\n# B\n\n## Two\n\nThird.", "x.md"), { kind: "heading", level: 2 });
    expect(plan.frontMatter).toHaveLength(1);
    const moved = mergeWithPrevious(plan, { act: 1, chapter: 0 });
    expect(importRequest(rename(moved, { act: 0, chapter: 0 }, "  "), "id-1", "p")).toEqual({
      importId: "id-1", projectId: "p", title: "x",
      acts: [{ title: "A", chapters: [{ title: "Untitled chapter", content: "First.\n\nSecond.\n\nThird." }] }],
    });
    expect(importRequest(frontMatterToChapter(plan, 0), "id-2").acts[0].chapters[0].content).toBe("Copyright 2026");
    const text = "One.\n\nTwo.\n\n\nThree.";
    expect(paragraphStarts(text).map((at) => text.slice(at, at + 3))).toEqual(["Two", "Thr"]);
  });
});

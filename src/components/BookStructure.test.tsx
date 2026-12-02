import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BookStructure as Structure, StructureChapter } from "../../shared/types";
import { BookStructure, BookStructureView } from "./BookStructure";
import { AnalyticsView, rememberedTab } from "./AnalyticsView";
import { markLabel, sceneCardLine, statusLine } from "../bookStructure";

const chapter = (id: string, words: number, over: Partial<StructureChapter> = {}): StructureChapter => ({
  id, title: `Chapter ${id}`, act_id: null, revision_status: "drafting", words, length: null, not_in_text: 0,
  scenes: [
    { passage_index: 0, words: Math.ceil(words / 2), length: null, card_id: "k", title: "The quay", status: "drafted" },
    { passage_index: 1, words: Math.floor(words / 2), length: null, card_id: null, title: null, status: null },
  ],
  ...over,
});
const structure = (over: Partial<Structure> = {}): Structure => ({
  words: 1500, median_chapter: 300, median_scene: 150, marks_chapters: true, marks_scenes: true,
  acts: [{ id: "one", title: "Part One", words: 600 }],
  chapters: [
    chapter("a", 300, { act_id: "one", revision_status: "done" }),
    chapter("b", 300, { act_id: "one", revision_status: "revising" }),
    chapter("c", 700, { length: "long", not_in_text: 2 }),
    chapter("d", 100, { length: "short" }),
    chapter("e", 100, { length: "short" }),
  ],
  status: { drafting: { chapters: 3, words: 900 }, revising: { chapters: 1, words: 300 }, done: { chapters: 1, words: 300 } },
  scene_status: { planned: 20, drafted: 64, revising: 22, done: 12 },
  unassigned: 4,
  ...over,
});
const view = (s: Structure, open: string[] = []) =>
  renderToStaticMarkup(<BookStructureView structure={s} onOpenChapter={() => {}} onOpenPassage={() => {}} initiallyOpen={open} />);
afterEach(() => vi.unstubAllGlobals());

describe("Book tab", () => {
  it("shows the summary, act headings, marks and the median line", () => {
    const html = view(structure());
    expect(html).toContain("<strong>1,500</strong> words in <strong>5</strong> chapters and <strong>10</strong> scenes · Based on saved text");
    expect(html).toContain("Part One · 600 words · 40%");
    expect(html).toContain("Long, about 2.3× your typical chapter");
    expect(html).toContain("Short, about 0.3× your typical chapter");
    expect(html).toContain("Typical chapter: 300 words");
    expect(html).toContain('class="book-median"');
    // Bars are split into scenes.
    expect(html.match(/class="book-seg/g)).toHaveLength(10);
  });

  it("expands a chapter into its scenes, with cards not in the text", () => {
    const html = view(structure(), ["c"]);
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain("The quay");
    expect(html).toContain("Scene 2");
    expect(html).toContain("+2 not in the text");
    expect(view(structure())).not.toContain("+2 not in the text");
  });

  it("outlines a marked scene and names it in the tooltip", () => {
    const s = structure();
    s.chapters[2].scenes[0] = { ...s.chapters[2].scenes[0], words: 400, length: "long" };
    const html = view(s);
    expect(html).toContain('class="book-seg is-long"');
    expect(html).toContain("Long, about 2.7× your typical scene");
  });

  it("shows the revision strip, totals and scene cards", () => {
    const html = view(structure());
    expect(html.match(/class="book-strip-part/g)).toHaveLength(5);
    expect(html).toContain("book-strip-part is-done");
    expect(html).toContain("Done 1 chapter · 300 words (20%)");
    expect(html).toContain("Revising 1 chapter · 300 words (20%)");
    expect(html).toContain("Drafting 3 chapters · 900 words (60%)");
    expect(html).toContain("Scene cards: 20 planned · 64 drafted · 22 revising · 12 done · 4 unassigned");
  });

  it("says when the book is too small for marks", () => {
    expect(view(structure({ marks_chapters: false }))).toContain("Lengths are marked once the book has 5 chapters with text.");
    expect(view(structure({ marks_scenes: false }))).toContain("8 scenes with text");
    expect(view(structure())).not.toContain("are marked once");
  });

  it("has an empty state and an offline state", () => {
    expect(view(structure({ chapters: [chapter("a", 0)], words: 0 }))).toContain("Write a chapter to see the book&#x27;s shape here.");
    const offline = renderToStaticMarkup(<BookStructure projectId="p" offline onOpenChapter={() => {}} onOpenPassage={() => {}} />);
    expect(offline).toContain("The Book page needs a connection.");
  });

  it("labels outliers by their ratio to the median", () => {
    expect(markLabel(690, 300, "long", "chapter")).toBe("Long, about 2.3× your typical chapter");
    expect(markLabel(300, 300, null, "chapter")).toBe("");
    expect(statusLine(structure({ words: 0 }), "done")).toContain("(0%)");
    expect(sceneCardLine(structure({ unassigned: 0 }))).not.toContain("unassigned");
  });
});

describe("Analytics tabs", () => {
  it("remembers the tab chosen on this device", () => {
    vi.stubGlobal("localStorage", { getItem: () => "book", setItem: () => {} });
    expect(rememberedTab()).toBe("book");
    const html = renderToStaticMarkup(<AnalyticsView projectId="p" offline onOpenChapter={() => {}} onOpenPassage={() => {}} />);
    expect(html).toMatch(/aria-selected="true"[^>]*>Book</);
    expect(html).toContain("The Book page needs a connection.");
  });

  it("opens on Writing by default, and when storage is blocked", () => {
    vi.stubGlobal("localStorage", { getItem: () => { throw new Error("blocked"); } });
    expect(rememberedTab()).toBe("writing");
    const html = renderToStaticMarkup(<AnalyticsView projectId="p" offline={false} onOpenChapter={() => {}} onOpenPassage={() => {}} />);
    expect(html).toMatch(/aria-selected="true"[^>]*>Writing</);
    expect(html).toContain("Loading analytics…");
  });
});

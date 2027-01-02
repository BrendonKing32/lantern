import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BookStructure as Structure, StructureChapter } from "../../shared/types";
import { BookStructure, BookStructureView } from "./BookStructure";
import { AnalyticsView, rememberedTab } from "./AnalyticsView";
import { markLabel, sceneCardLine, statusLine } from "../bookStructure";

const chapter = (id: string, words: number, over: Partial<StructureChapter> = {}): StructureChapter => ({
  id, title: `Chapter ${id}`, act_id: null, revision_status: "drafting", words, length: null, not_in_text: 0,
  scenes: [
    { passage_index: 0, words: Math.ceil(words / 2), length: null, card_id: "k", title: "The quay", status: "drafted", pov: "Mara", location: "Harbour", dialogue_words: 0 },
    { passage_index: 1, words: Math.floor(words / 2), length: null, card_id: null, title: null, status: null, pov: "", location: "", dialogue_words: 0 },
  ],
  dialogue_words: 0,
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
  pov: [], locations: [], characters: [], carded_words: 0, no_pov_words: 0, no_location_words: 0, uncarded_words: 0, dialogue_words: 0,
  ...over,
});
const view = (s: Structure, open: string[] = []) =>
  renderToStaticMarkup(<BookStructureView structure={s} onOpenChapter={() => {}} onOpenPassage={() => {}} onOpenEntry={() => {}} initiallyOpen={open} />);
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
    expect(html.match(/class="book-seg(?! is-dialogue| is-narration)/g)).toHaveLength(10);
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
    const offline = renderToStaticMarkup(<BookStructure projectId="p" offline onOpenChapter={() => {}} onOpenPassage={() => {}} onOpenEntry={() => {}} />);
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
  const props = {
    projectId: "p", chapters: [], entries: [], onOpenChapter: () => {}, onOpenPassage: () => {}, onOpenQuote: () => {}, onOpenEcho: () => {}, dialect: "american" as const, habits: { current: null }, onOpenNotes: () => {}, onOpenEntry: () => {},
    milestones: [], milestonesError: null, onCompareMilestone: () => {}, targetWords: null,
  };
  it("remembers the tab chosen on this device", () => {
    vi.stubGlobal("localStorage", { getItem: () => "book", setItem: () => {} });
    expect(rememberedTab()).toBe("book");
    const html = renderToStaticMarkup(<AnalyticsView {...props} offline />);
    expect(html).toMatch(/aria-selected="true"[^>]*>Book</);
    expect(html).toContain("The Book page needs a connection.");
  });

  it("opens on Writing by default, and when storage is blocked", () => {
    vi.stubGlobal("localStorage", { getItem: () => { throw new Error("blocked"); } });
    expect(rememberedTab()).toBe("writing");
    const html = renderToStaticMarkup(<AnalyticsView {...props} offline={false} />);
    expect(html).toMatch(/aria-selected="true"[^>]*>Writing</);
    expect(html).toContain("Loading analytics…");
  });
});

describe("point of view, locations and dialogue panels", () => {
  const row = (name: string, words: number, over: Partial<Structure["pov"][number]> = {}) => ({
    name, entry_id: null, words, scenes: 2, not_in_text: 0, chapters: ["a"], absence: null, ...over,
  });
  const book = (over: Partial<Structure> = {}) => structure({ carded_words: 1000, uncarded_words: 0, ...over });

  it("shows each point of view's share, presence strip and a long absence", () => {
    const html = view(book({
      pov: [
        row("Mara", 520, { scenes: 38, not_in_text: 3, chapters: ["a", "e"], absence: { words: 1100, after_chapter: "a", before_chapter: "e" } }),
        row("Tom", 300, { absence: { words: 100, after_chapter: "a", before_chapter: null } }),
      ],
      no_pov_words: 180,
    }));
    expect(html).toContain("Mara · 520 words · 52% · 38 scenes");
    expect(html).toContain("+3 not in the text");
    expect(html.match(/book-presence-cell is-on/g)?.length).toBe(3); // Mara in a and e, Tom in a
    expect(html).toContain("Not seen for 1,100 words, between Chapter a and Chapter e");
    expect(html).not.toContain("Not seen for 100 words");
    expect(html).toContain("No point of view · 180 words · 18%");
  });

  it("makes a name in the Story Guide a button, and leaves other names as text", () => {
    const html = view(book({
      pov: [row("Mara Hale", 500, { entry_id: "e1" }), row("Tom", 100)],
      characters: [
        { name: "Mara Hale", entry_id: "e1", scenes: [], longest_gap: null },
        { name: "Tom", entry_id: null, scenes: [], longest_gap: null },
      ],
    }));
    expect(html).toMatch(/<button class="book-entry"[^>]*>Mara Hale<\/button> · 500 words · 50% · 2 scenes/);
    expect(html).toContain("Tom · 100 words");
    expect(html.match(/class="book-entry"/g)).toHaveLength(1);
    expect(html).toContain('aria-label="Open Mara Hale in the Story Guide"');
    expect(html).not.toContain('aria-label="Open Tom in the Story Guide"');
  });

  it("says how much the cards cover, and nothing at 100%", () => {
    expect(view(book({ pov: [row("Mara", 500)], carded_words: 620, uncarded_words: 380 })))
      .toContain("Scene cards cover 62% of the book.");
    expect(view(book({ pov: [row("Mara", 500)] }))).not.toContain("Scene cards cover");
  });

  it("lists ten locations, then Show all, without presence strips", () => {
    const locations = Array.from({ length: 23 }, (_, i) => row(`Place ${i}`, 100 - i));
    const html = view(book({ locations }));
    expect(html).toContain("Place 9 ·");
    expect(html).not.toContain("Place 10 ·");
    expect(html).toContain("Show all 23");
    expect(html).not.toContain("book-presence");
  });

  it("has empty states for points of view and locations", () => {
    const html = view(book());
    expect(html).toContain("Give scene cards a point of view in <strong>Scenes</strong>");
    expect(html).toContain("Give scene cards a location in <strong>Scenes</strong>");
  });

  it("shows each chapter's dialogue share, the book line and the quotation-mark note", () => {
    const s = book({ dialogue_words: 450 });
    s.chapters[0] = { ...s.chapters[0], dialogue_words: 102 };
    const html = view(s);
    expect(html).toContain("Dialogue is text inside quotation marks.");
    expect(html).toContain("34% dialogue");
    expect(html).toContain("Book: 30%");
    expect(html).not.toContain("marks speech another way");
  });

  it("lists a chapter's scenes' dialogue shares when expanded", () => {
    const s = book();
    s.chapters[0].scenes[0] = { ...s.chapters[0].scenes[0], dialogue_words: 75 };
    expect(renderToStaticMarkup(<BookStructureView structure={s} onOpenChapter={() => {}} onOpenPassage={() => {}} onOpenEntry={() => {}} initiallyOpen={["a"]} />))
      .toContain("50% dialogue");
  });

  it("explains when a long book has almost no quoted dialogue", () => {
    expect(view(book({ words: 6000, dialogue_words: 100 }))).toContain("If your book marks speech another way, this panel won");
    expect(view(book({ words: 4000, dialogue_words: 0 }))).not.toContain("marks speech another way");
  });
});

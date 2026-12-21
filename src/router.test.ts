import { describe, expect, it, vi } from "vitest";
import { chapterFindHash, openItem, parseRoute, seriesGuideHash, seriesSearchHash, seriesTimelineHash } from "./router";

describe("changelog routing", () => {
  it("opens the changelog by hash without changing project routes", () => {
    expect(parseRoute("/", "#/changelog")).toEqual({ changelog: true });
    expect(parseRoute("/", "#/changelog/")).toEqual({ changelog: true });
    expect(parseRoute("/", "#/p/project-1/chapter-1")).toEqual({
      projectId: "project-1",
      chapterId: "chapter-1",
    });
  });

  it("keeps a public share route ahead of the changelog hash", () => {
    expect(parseRoute("/share/example%20token", "#/changelog")).toEqual({ shareToken: "example token" });
  });
});

describe("theme designer routing", () => {
  it("opens the Theme designer by hash", () => {
    expect(parseRoute("/", "#/themes")).toEqual({ themes: true });
    expect(parseRoute("/", "#/themes/")).toEqual({ themes: true });
    expect(parseRoute("/share/t", "#/themes")).toEqual({ shareToken: "t" });
  });
});

describe("opening a captured entry or card", () => {
  it("opens a novel at a Story Guide entry or scene card instead of a chapter", () => {
    expect(parseRoute("/", "#/p/p1/guide/e1")).toEqual({ projectId: "p1", open: { view: "bible", id: "e1" } });
    expect(parseRoute("/", "#/p/p1/scenes/s1/")).toEqual({ projectId: "p1", open: { view: "scenes", id: "s1" } });
    expect(parseRoute("/", "#/p/p1/c1")).toEqual({ projectId: "p1", chapterId: "c1" });
  });

  it("links to the saved object in its usual view", () => {
    const location = { hash: "#/" };
    vi.stubGlobal("window", { location });
    try {
      openItem("p1", { view: "bible", id: "e1" });
      expect(parseRoute("/", location.hash)).toEqual({ projectId: "p1", open: { view: "bible", id: "e1" } });
      openItem("p1", { view: "scenes", id: "s 1" });
      expect(parseRoute("/", location.hash)).toEqual({ projectId: "p1", open: { view: "scenes", id: "s 1" } });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("series guide routing", () => {
  it("opens a series' Story Guide, at an entry and with a way back to a novel", () => {
    expect(parseRoute("/", "#/series/s-1/guide")).toEqual({ seriesGuide: { seriesId: "s-1" } });
    const hash = seriesGuideHash({ seriesId: "s-1", entryId: "e 2", fromProjectId: "p-3" });
    expect(parseRoute("/", hash)).toEqual({ seriesGuide: { seriesId: "s-1", entryId: "e 2", fromProjectId: "p-3" } });
    // Novel routes are unchanged.
    expect(parseRoute("/", "#/p/series")).toEqual({ projectId: "series", chapterId: undefined });
  });
});

describe("series search and timeline routing", () => {
  it("opens a series search with its query and options, and a series timeline", () => {
    expect(parseRoute("/", "#/series/s-1/search")).toEqual({ seriesSearch: { seriesId: "s-1" } });
    const hash = seriesSearchHash({ seriesId: "s-1", query: "the lamp & ash?", matchCase: true, archived: true });
    expect(parseRoute("/", hash)).toEqual({ seriesSearch: { seriesId: "s-1", query: "the lamp & ash?", matchCase: true, archived: true } });
    expect(parseRoute("/", seriesTimelineHash({ seriesId: "s-1" }))).toEqual({ seriesTimeline: { seriesId: "s-1" } });
    expect(parseRoute("/", seriesTimelineHash({ seriesId: "s-1", archived: true }))).toEqual({ seriesTimeline: { seriesId: "s-1", archived: true } });
  });

  it("opens a novel at a chapter with text to find, leaving plain chapter routes alone", () => {
    expect(parseRoute("/", chapterFindHash("p1", "c2", "a lamp, lit?/#"))).toEqual({ projectId: "p1", chapterId: "c2", find: "a lamp, lit?/#" });
    expect(parseRoute("/", "#/p/p1/c2")).toEqual({ projectId: "p1", chapterId: "c2" });
  });

  it("carries which copy of the text to select, leaving it out for the first", () => {
    expect(chapterFindHash("p1", "c2", '"No."')).not.toContain("nth");
    expect(chapterFindHash("p1", "c2", '"No."', 0)).not.toContain("nth");
    const third = chapterFindHash("p1", "c2", '"No."', 2);
    expect(third).toContain("nth=2");
    expect(parseRoute("/", third)).toEqual({ projectId: "p1", chapterId: "c2", find: '"No."', findOccurrence: 2 });
  });

  it("ignores a copy number that isn't a whole number of 0 or more, or has no text to find", () => {
    for (const nth of ["-1", "1.5", "abc", "", "0"]) {
      expect(parseRoute("/", `#/p/p1/c2?find=lamp&nth=${nth}`)).toEqual({ projectId: "p1", chapterId: "c2", find: "lamp" });
    }
    expect(parseRoute("/", "#/p/p1/c2?nth=2")).toEqual({ projectId: "p1", chapterId: "c2" });
  });
});

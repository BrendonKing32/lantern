import { describe, expect, it, vi } from "vitest";
import { openItem, parseRoute } from "./router";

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

import { describe, expect, it } from "vitest";
import type { BibleEntry, ProjectSummary, Series, SeriesEntry } from "../shared/types";
import { foldName, goToIndex, goToResults, isGoToShortcut, novelIndex, recentPlaces, shelfIndex, withRecent, type GoToLists } from "./goTo";

const at = { created_at: "2026", updated_at: "2026", body: "", born: "" };
const entry = (id: string, name: string, aliases: string[] = [], kind: BibleEntry["kind"] = "character"): BibleEntry =>
  ({ id, project_id: "p", kind, name, aliases, ...at });
const seriesEntry = (id: string, name: string, aliases: string[] = []): SeriesEntry =>
  ({ id, series_id: "s", kind: "place", name, aliases, ...at });
const chapter = (id: string, title: string) => ({ id, title });
const scene = (id: string, title: string, chapter_id: string | null = null, position = 0) => ({ id, title, chapter_id, position });

const index = (lists: Partial<GoToLists>) =>
  goToIndex({ chapters: [], scenes: [], entries: [], seriesEntries: [], threads: [], views: [], ...lists });
const find = (lists: Partial<GoToLists>, text: string) => goToResults(index(lists), text).results;
const keys = (lists: Partial<GoToLists>, text: string) => find(lists, text).map((r) => r.place.key);

describe("matching names", () => {
  it("ignores case, accents and the kind of apostrophe", () => {
    expect(keys({ entries: [entry("z", "Zoë")] }, "zoe")).toEqual(["entry:z"]);
    expect(keys({ entries: [entry("z", "Zoe")] }, "ZOË")).toEqual(["entry:z"]);
    expect(keys({ entries: [entry("s", "Søren Łuk")] }, "soren luk")).toEqual(["entry:s"]);
    expect(keys({ threads: [{ id: "d", name: "Mara’s debt" }] }, "mara's")).toEqual(["thread:d"]);
    expect(foldName("  The   Ford ")).toBe("the ford");
  });

  it("needs every word typed, in any order", () => {
    const chapters = [chapter("a", "The storm breaks"), chapter("b", "After the storm")];
    expect(keys({ chapters }, "storm the")).toEqual(["chapter:a", "chapter:b"]);
    expect(keys({ chapters }, "storm after")).toEqual(["chapter:b"]);
    expect(keys({ chapters }, "storm harbour")).toEqual([]);
  });

  it("finds a chapter by its whole number, alone or with a word of its title", () => {
    const chapters = Array.from({ length: 21 }, (_, i) => chapter(`c${i + 1}`, i === 11 ? "The ford" : `Part ${i + 1}`));
    expect(keys({ chapters }, "12")).toEqual(["chapter:c12"]);
    expect(keys({ chapters }, "12 ford")).toEqual(["chapter:c12"]);
    expect(keys({ chapters, scenes: [scene("s", "12 candles")] }, "12")).toEqual(["chapter:c12", "scene:s"]);
    expect(find({ chapters }, "12")[0].place).toMatchObject({ name: "The ford", detail: "Chapter 12" });
  });

  it("finds an entry by another name, and shows it only when that is what matched", () => {
    const entries = [entry("m", "Mara Hale", ["Mouse", "Mara the Quick"])];
    expect(find({ entries }, "mouse")).toEqual([{ place: expect.objectContaining({ key: "entry:m", name: "Mara Hale" }), also: "Mouse" }]);
    expect(find({ entries }, "mara")[0].also).toBeUndefined();
    expect(find({ entries }, "quick")[0].also).toBe("Mara the Quick");
  });

  it("finds nothing for nothing typed", () => {
    expect(goToResults(index({ chapters: [chapter("a", "One")] }), "  ")).toEqual({ results: [], found: 0 });
  });
});

describe("the order of results", () => {
  it("puts the whole name first, then its start, a word's start, and anywhere", () => {
    const threads = ["Seaford", "Over the ford", "Ford crossing", "Ford"].map((name) => ({ id: name, name }));
    expect(find({ threads }, "ford").map((r) => r.place.name)).toEqual(["Ford", "Ford crossing", "Over the ford", "Seaford"]);
  });

  it("settles ties by kind, then book or list order", () => {
    const lists: Partial<GoToLists> = {
      views: [["write", "Storm"]],
      threads: [{ id: "t", name: "Storm" }],
      seriesEntries: [seriesEntry("se", "Storm glass")],
      entries: [entry("e", "Storm")],
      scenes: [scene("loose", "Storm"), scene("s3", "Storm", "b"), scene("s2", "Storm", "a", 1), scene("s1", "Storm", "a", 0)],
      chapters: [chapter("a", "Storm"), chapter("b", "Storm")],
    };
    expect(keys(lists, "storm")).toEqual([
      "chapter:a", "chapter:b", "scene:s1", "scene:s2", "scene:s3", "scene:loose", "entry:e", "thread:t", "view:write", "series_entry:se",
    ]);
  });

  it("gives at most 12, the best of them all, and says how many there are", () => {
    const scenes = Array.from({ length: 40 }, (_, i) => scene(`s${i}`, `Night ${i}`, null, i));
    const { results, found } = goToResults(index({ scenes, threads: [{ id: "t", name: "Night" }] }), "night");
    expect(results).toHaveLength(12);
    expect(results[0].place.key).toBe("thread:t");
    expect(found).toBe(41);
  });
});

describe("what each place is", () => {
  it("names a card's chapter, or says it has none", () => {
    const lists = { chapters: [chapter("a", "One"), chapter("b", "The storm")], scenes: [scene("s", "Ferry", "b"), scene("u", "Ferry"), scene("gone", "Ferry", "deleted"), scene("blank", "", "a")] };
    expect(find(lists, "ferry").map((r) => r.place.detail)).toEqual(["Scene · 2. The storm", "Scene · Not in a chapter"]);
    expect(find(lists, "untitled")[0].place.key).toBe("scene:blank");
  });

  it("leaves out a series entry the novel's own entries hide, and marks the rest", () => {
    const lists = { entries: [entry("m", "Mara")], seriesEntries: [seriesEntry("sm", "Mara"), seriesEntry("sh", "Marazion")] };
    expect(find(lists, "mara").map((r) => [r.place.key, r.place.detail])).toEqual([["entry:m", "Character"], ["series_entry:sh", "Place · from the series"]]);
  });
});

describe("novels and series", () => {
  const novel = (id: string, title: string, archived_at: string | null = null): ProjectSummary =>
    ({ id, title, created_at: "2026", updated_at: "2026", archived_at, chapter_count: 1, word_count: 1 });
  const series = (id: string, title: string, project_ids: string[]): Series =>
    ({ id, title, position: 0, created_at: "2026", updated_at: "2026", project_ids });
  const found = (index: ReturnType<typeof shelfIndex>, text: string) => goToResults(index, text).results.map((r) => `${r.place.name} (${r.place.detail})`);

  it("finds a novel by its title and a series by its pages, without archived novels", () => {
    const shelf = shelfIndex(
      [novel("loose", "Tide tables"), novel("old", "Tidewrack", "2026"), novel("b", "Low tide"), novel("a", "High tide")],
      [series("s", "Tidewater", ["a", "old", "b"])],
    );
    expect(found(shelf, "tide")).toEqual([
      "Tide tables (Novel)",
      "Tidewater: Story Guide (Series)", "Tidewater: Search series (Series)", "Tidewater: Timeline (Series)",
      "High tide (Novel · Book 1 of Tidewater)", "Low tide (Novel · Book 3 of Tidewater)",
    ]);
    expect(found(shelf, "timeline tidewater")).toEqual(["Tidewater: Timeline (Series)"]);
    expect(found(shelf, "wrack")).toEqual([]);
  });

  it("lists other novels under this one's places, and keeps room for three", () => {
    const novels = novelIndex([novel("open", "Night"), ...Array.from({ length: 5 }, (_, i) => novel(`n${i}`, `Night ${i}`))], [], "open");
    const few = goToResults(index({ scenes: [scene("s", "A long night")] }), "night", novels);
    expect(few.results.map((r) => r.place.key)).toEqual(["scene:s", "novel:n0", "novel:n1", "novel:n2", "novel:n3", "novel:n4"]);

    const scenes = Array.from({ length: 40 }, (_, i) => scene(`s${i}`, `Night ${i}`, null, i));
    const many = goToResults(index({ scenes }), "night", novels);
    expect(many.results).toHaveLength(12);
    expect(many.results.slice(8).map((r) => r.place.key)).toEqual(["scene:s8", "novel:n0", "novel:n1", "novel:n2"]);
    expect(many.found).toBe(45);
  });
});

describe("places chosen lately", () => {
  it("keeps five, newest first and each once", () => {
    const kept = ["a", "b", "c", "d", "e", "f"].reduce<string[]>((list, key) => withRecent(list, key), []);
    expect(kept).toEqual(["f", "e", "d", "c", "b"]);
    expect(withRecent(kept, "d")).toEqual(["d", "f", "e", "c", "b"]);
  });

  it("leaves out what's open and what has gone", () => {
    const chapters = [chapter("a", "One"), chapter("b", "Two")];
    expect(recentPlaces(index({ chapters }), ["chapter:b", "thread:gone", "chapter:a"], ["chapter:b"]).map((r) => r.place.name)).toEqual(["One"]);
  });
});

it("takes under 20 ms a keystroke with 500 chapters and 2,000 cards", () => {
  const chapters = Array.from({ length: 500 }, (_, i) => chapter(`c${i}`, `The crossing at Zoë’s ford, part ${i}`));
  const scenes = Array.from({ length: 2000 }, (_, i) => scene(`s${i}`, `Mara argues with the ferryman again ${i}`, `c${i % 500}`, i));
  const ready = index({ chapters, scenes });
  const typed = "mara the ferryman 19";
  const times = Array.from({ length: typed.length * 3 }, (_, i) => {
    const started = performance.now();
    goToResults(ready, typed.slice(0, (i % typed.length) + 1));
    return performance.now() - started;
  }).sort((a, b) => a - b);
  // The middle one, so a pause in a busy test run isn't taken for a slow search.
  expect(times[Math.floor(times.length / 2)]).toBeLessThan(20);
});

describe("the shortcut", () => {
  const key = { code: "KeyG", key: "g", altKey: true, shiftKey: false, metaKey: false, ctrlKey: true };
  it("is Ctrl+Alt+G, or ⌘⌥G on a Mac where Option changes the key", () => {
    expect(isGoToShortcut(key)).toBe(true);
    expect(isGoToShortcut({ ...key, key: "©", ctrlKey: false, metaKey: true })).toBe(true);
    expect(isGoToShortcut({ ...key, altKey: false })).toBe(false);
    expect(isGoToShortcut({ ...key, shiftKey: true })).toBe(false);
    expect(isGoToShortcut({ ...key, code: "KeyF", key: "f" })).toBe(false);
  });
});

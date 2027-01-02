import { describe, expect, it } from "vitest";
import { nameResolver } from "../shared/sceneNames";
import type { BibleEntry, ChapterMeta, SceneMeta, SeriesEntry } from "../shared/types";
import { guideIndex } from "../shared/wikilinks";
import { cannotKeep, cardsWithName, entryScenes, entryScenesLine, linksToName, lostNames, stillSay } from "./entryScenes";

const chapters = ["a", "b"].map((id) => ({ id, title: `Chapter ${id}` }) as ChapterMeta);
const card = (id: string, over: Partial<SceneMeta> = {}) => ({
  id, chapter_id: null, title: id, pov: "", location: "", characters: "", position: 0, in_text: false, passage_index: null, ...over,
}) as SceneMeta;
const inText = (chapter_id: string, passage_index: number, over: Partial<SceneMeta> = {}) => ({ chapter_id, passage_index, in_text: true, ...over });
const mara = { id: "mara", project_id: "p", kind: "character", name: "Mara Hale", aliases: ["Mara"] } as unknown as BibleEntry;
const seriesMara = { id: "s-mara", series_id: "s", kind: "character", name: "Mara", aliases: ["The keeper"] } as unknown as SeriesEntry;
const resolve = nameResolver(guideIndex([mara], [seriesMara]));

describe("entryScenes", () => {
  it("counts a card once as point of view or present, by any of the entry's names", () => {
    const found = entryScenes("mara", [
      card("1", { pov: "mara", characters: "Mara Hale, Tom" }),
      card("2", { pov: "Tom", characters: "Tom, MARA, Mara Hale" }),
      card("3", { location: "Mara", pov: "Mara" }),
      card("4", { pov: "Tom", characters: "Marabel" }),
    ], chapters, resolve);
    expect(found).toMatchObject({ pov: 2, more: 1, set: 1 });
    expect(found.scenes.map((s) => s.scene.id)).toEqual(["1", "2", "3"]);
    expect(entryScenes("mara", [card("5", { location: "Mara" }), card("6", { characters: "Mara" })], chapters, resolve).scenes.map((s) => s.present)).toEqual([false, true]);
    expect(entryScenesLine(found)).toBe("Point of view in 2, in 1 more, set here 1");
  });

  it("lists scenes in reading order, then cards not in the text", () => {
    const pov = "Mara";
    const found = entryScenes("mara", [
      card("loose", { pov }),
      card("planned b", { pov, chapter_id: "b" }),
      card("b0", { pov, ...inText("b", 0) }),
      card("planned a", { pov, chapter_id: "a", position: 0 }),
      // The cards' own order can differ from the text's.
      card("a2", { pov, ...inText("a", 2, { position: 1 }) }),
      card("a0", { pov, ...inText("a", 0, { position: 2 }) }),
    ], chapters, resolve);
    expect(found.scenes.map((s) => [s.scene.id, s.chapter?.id ?? null, s.planned])).toEqual([
      ["a0", "a", false], ["a2", "a", false], ["b0", "b", false],
      ["planned a", "a", true], ["planned b", "b", true], ["loose", null, true],
    ]);
  });

  it("keeps a card whose chapter isn't there, after those whose chapter is", () => {
    const found = entryScenes("mara", [card("gone", { pov: "Mara", ...inText("deleted", 0) }), card("b0", { pov: "Mara", ...inText("b", 0) })], chapters, resolve);
    expect(found.scenes.map((s) => [s.scene.id, s.chapter?.id ?? null])).toEqual([["b0", "b"], ["gone", null]]);
  });

  it("counts nothing when there are no cards", () => {
    expect(entryScenes("mara", [], chapters, resolve)).toEqual({ pov: 0, more: 0, set: 0, scenes: [] });
  });

  it("gives a series entry only the names the novel's own entries don't use", () => {
    const cards = [card("1", { pov: "Mara" }), card("2", { pov: "The keeper" })];
    expect(entryScenes("s-mara", cards, chapters, resolve).scenes.map((s) => s.scene.id)).toEqual(["2"]);
  });
});

describe("what still uses an old name", () => {
  it("counts each card once, and links by their target only", () => {
    const cards = [card("1", { pov: "mara", characters: "Mara" }), card("2", { location: " Mara " }), card("3", { pov: "Mara Hale" })];
    expect(cardsWithName(cards, "Mara")).toBe(2);
    expect(linksToName("[[Mara]] met [[mara|her]], [[Mara Hale]] and Mara. [[Tom|Mara]]", "Mara")).toBe(2);
  });

  it("leaves out an old name that still finds an entry: another's, the series', or this one's in other capitals", () => {
    const renamed = { ...mara, name: "Wren", aliases: [] };
    const tom = { ...mara, id: "tom", name: "Tom", aliases: ["Mara Hale"] };
    expect(lostNames(["Mara", "Mara Hale"], nameResolver(guideIndex([renamed], [])))).toEqual(["Mara", "Mara Hale"]);
    expect(lostNames(["Mara", "Mara Hale"], nameResolver(guideIndex([renamed], [seriesMara])))).toEqual(["Mara Hale"]);
    expect(lostNames(["Mara Hale"], nameResolver(guideIndex([renamed, tom], [])))).toEqual([]);
    expect(lostNames(["wren"], nameResolver(guideIndex([renamed], [])))).toEqual([]);
  });

  it("says so in words, and nothing when nothing does", () => {
    expect(stillSay("Mara", 3, 5)).toBe("3 scene cards and 5 links still say “Mara”.");
    expect(stillSay("Mara", 1, 1)).toBe("1 scene card and 1 link still say “Mara”.");
    expect(stillSay("Mara", 1, 0)).toBe("1 scene card still says “Mara”.");
    expect(stillSay("Mara", 0, 1)).toBe("1 link still says “Mara”.");
    expect(stillSay("Mara", 0, 0)).toBe("");
  });

  it("says why a name can't be kept", () => {
    expect(cannotKeep("Mara", ["The keeper"])).toBe("");
    expect(cannotKeep("Hale, Mara", [])).toContain("comma");
    expect(cannotKeep("M".repeat(101), [])).toContain("100 characters");
    expect(cannotKeep("Mara", Array.from({ length: 30 }, (_, i) => `n${i}`))).toContain("30 other names");
  });
});

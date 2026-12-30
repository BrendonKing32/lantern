import { describe, expect, it } from "vitest";
import { bySpelling, cardNames, nameResolver } from "./sceneNames";
import type { BibleEntry } from "./types";
import { guideIndex } from "./wikilinks";

describe("cardNames", () => {
  it("trims names and drops empty ones and repeats", () => {
    expect(cardNames({ pov: " Mara ", location: " ", characters: "Tom, , tom ,Mara," }))
      .toEqual({ pov: "Mara", location: "", characters: ["Tom", "Mara"] });
    expect(cardNames({ pov: "", location: "", characters: "" }).characters).toEqual([]);
  });
});

describe("nameResolver", () => {
  const mara = { id: "m", project_id: "p", name: "Mara Hale", aliases: ["Mara"] } as unknown as BibleEntry;
  const resolve = nameResolver(guideIndex([mara], []));

  it("finds an entry by its name or another name, ignoring case and spaces around it", () => {
    for (const typed of ["Mara", " mara hale "]) expect(resolve(typed)).toEqual({ key: "m", name: "Mara Hale", entry: mara });
  });

  it("keeps a name with no entry as typed, and gives an empty name an empty key", () => {
    expect(resolve(" Tom ")).toEqual({ key: "tom", name: "Tom", entry: null });
    expect(resolve("  ").key).toBe("");
    expect(bySpelling("Mara")).toEqual({ key: "mara", name: "Mara", entry: null });
  });
});

import { describe, expect, it } from "vitest";
import { ageAt, entryAge, formatAge, formatBorn, namesUnborn, parseBorn } from "./ages";
import { nameResolver } from "./sceneNames";
import { parseStoryTime } from "./storyTime";
import type { BibleEntry, SceneMeta } from "./types";
import { guideIndex } from "./wikilinks";

const read = (text: string) => {
  const born = parseBorn(text);
  return born && formatBorn(born);
};
const when = (text: string) => {
  const time = parseStoryTime(text);
  return { story_kind: time?.kind ?? null, story_at: time?.at ?? null };
};
const age = (born: string, scene: string) => {
  const at = ageAt(parseBorn(born)!, when(scene));
  return at && formatAge(at);
};

describe("reading Born", () => {
  it("reads a full date in each way a scene card can have one", () => {
    for (const text of ["1862-06-14", "14 June 1862", "14th June 1862", "14 Jun 1862", "June 14, 1862", "june 14 1862", "Saturday 14 June 1862", " 14  June 1862. "]) {
      expect(read(text), text).toBe("14 June 1862");
    }
  });

  it("reads a month and year, and a year alone", () => {
    for (const text of ["June 1862", "jun 1862", "June, 1862", "1862-06"]) expect(read(text), text).toBe("June 1862");
    expect(read("1862")).toBe("the year 1862");
    expect(parseBorn("February 1864")).toEqual({ kind: "date", earliest: parseStoryTime("1864-02-01")!.at / 1440, latest: parseStoryTime("1864-02-29")!.at / 1440 });
  });

  it("reads an age on a day", () => {
    expect(parseBorn("34 on Day 1")).toEqual({ kind: "day", age: 34, day: 0 });
    expect(read("34 on day three")).toBe("34 on Day 3");
  });

  it("leaves anything less exact, or impossible, unread", () => {
    for (const text of ["", "34", "June 14", "14 June", "about 1862", "1862?", "1862 or 1863", "14 June 1862 or 1863", "the year of the flood",
      "31 June 1862", "1900-02-29", "Monday 14 June 1862", "Juno 1862", "1862-13", "0000", "10000", "Day 1", "34 on Day 0", "34 on Day one hundred", "34 on 14 June 1862"]) {
      expect(parseBorn(text), text).toBeNull();
    }
  });

  it("reads dates before year 1000", () => {
    expect(read("862")).toBe("the year 862");
    expect(read("0062")).toBe("the year 62");
    expect(read("14 June 62")).toBe("14 June 62");
    expect(read("March 862")).toBe("March 862");
    expect(age("862", "1 May 899")).toBe("36 or 37");
    expect(age("1 January 1", "1 January 100")).toBe("99");
  });
});

describe("working out an age", () => {
  it("changes on the birthday when it's known", () => {
    expect(age("14 June 1862", "13 June 1888")).toBe("25");
    expect(age("14 June 1862", "14 June 1888")).toBe("26");
    expect(age("14 June 1862", "13 June 1888, 23:59")).toBe("25");
  });

  it("gives both ages until the birthday must have passed", () => {
    expect(age("1862", "14 June 1888")).toBe("25 or 26");
    expect(age("1862", "1 January 1888")).toBe("25 or 26");
    expect(age("1862", "31 December 1888")).toBe("26");
    expect(age("June 1862", "31 May 1888")).toBe("25");
    expect(age("June 1862", "1 June 1888")).toBe("25 or 26");
    expect(age("June 1862", "29 June 1888")).toBe("25 or 26");
    expect(age("June 1862", "30 June 1888")).toBe("26");
  });

  it("has someone born on 29 February turn a year older on 1 March in other years", () => {
    expect(age("29 February 1864", "28 February 1889")).toBe("24");
    expect(age("29 February 1864", "1 March 1889")).toBe("25");
    expect(age("29 February 1864", "28 February 1888")).toBe("23");
    expect(age("29 February 1864", "29 February 1888")).toBe("24");
    // 1900 wasn't a leap year.
    expect(age("29 February 1864", "28 February 1900")).toBe("35");
    expect(age("29 February 1864", "1 March 1900")).toBe("36");
  });

  it("counts day numbers from a birthday that isn't known", () => {
    expect(age("34 on Day 1", "Day 1")).toBe("34");
    expect(age("34 on Day 1", "Day 1, evening")).toBe("34");
    expect(age("34 on Day 1", "Day 2")).toBe("34 or 35");
    expect(age("34 on Day 1", "Day 366")).toBe("34 or 35");
    // By now a birthday has passed, in a leap year too.
    expect(age("34 on Day 1", "Day 367")).toBe("35 or 36");
    expect(age("34 on Day 1", "Day 400")).toBe("35 or 36");
    expect(age("34 on Day 400", "Day 399")).toBe("33 or 34");
    expect(age("34 on Day 400", "Day 1")).toBe("32 or 33");
  });

  it("is in months under two years old", () => {
    expect(age("14 June 1862", "14 June 1862")).toBe("under a month");
    expect(age("14 June 1862", "14 July 1862")).toBe("1 month");
    expect(age("14 June 1862", "13 June 1864")).toBe("23 months");
    expect(age("14 June 1862", "14 June 1864")).toBe("2");
    expect(age("June 1862", "14 August 1863")).toBe("13 or 14 months");
    expect(age("1862", "1 March 1862")).toBe("under 3 months");
    expect(age("1862", "1 March 1863")).toBe("2 to 14 months");
    expect(age("1862", "1 March 1864")).toBe("1 or 2");
    expect(age("0 on Day 1", "Day 1")).toBe("under 12 months");
    expect(age("0 on Day 1", "Day 100")).toBe("3 to 15 months");
    expect(age("1 on Day 1", "Day 1")).toBe("12 to 23 months");
  });

  it("says not born only before the earliest day it could have been", () => {
    expect(age("14 June 1862", "13 June 1862")).toBe("not born yet");
    expect(age("1862", "31 December 1861")).toBe("not born yet");
    expect(age("1862", "1 January 1862")).toBe("under a month");
    expect(age("0 on Day 400", "Day 35")).toBe("under a month");
    expect(age("0 on Day 400", "Day 33")).toBe("not born yet");
  });

  it("never compares a date with a day number, or an undated scene", () => {
    expect(age("14 June 1862", "Day 3")).toBeNull();
    expect(age("34 on Day 1", "14 June 1888")).toBeNull();
    expect(age("14 June 1862", "Before the war")).toBeNull();
  });
});

describe("the people on a card", () => {
  const entry = (id: string, kind: string, name: string, born?: string) => ({ id, project_id: "p", kind, name, aliases: [], born }) as unknown as BibleEntry;
  const entries = [entry("m", "character", "Mara", "1862"), entry("t", "character", "Tom", "1890"), entry("h", "place", "Harbour", "1890"), entry("o", "character", "Old copy")];
  const scene = { pov: "Mara", characters: "", location: "", ...when("14 June 1888") } as SceneMeta;
  const resolve = nameResolver(guideIndex(entries, []));

  it("gives an age only to characters with a Born", () => {
    expect(entries.map((e) => entryAge(e, scene))).toEqual([{ from: 25, to: 26, unit: "years" }, "not born", null, null]);
    expect(entryAge(null, scene)).toBeNull();
  });

  it("finds someone not born yet in POV or Characters, and not in Location", () => {
    expect(namesUnborn(scene, resolve)).toBe(false);
    expect(namesUnborn({ ...scene, pov: "tom" }, resolve)).toBe(true);
    expect(namesUnborn({ ...scene, characters: "Mara, Tom" }, resolve)).toBe(true);
    expect(namesUnborn({ ...scene, location: "Tom", characters: "Harbour" }, resolve)).toBe(false);
    expect(namesUnborn({ ...scene, pov: "Tom", ...when("") }, resolve)).toBe(false);
  });
});

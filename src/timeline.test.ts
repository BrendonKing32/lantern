import { describe, expect, it } from "vitest";
import { nameResolver } from "../shared/sceneNames";
import type { BibleEntry, SceneMeta } from "../shared/types";
import { guideIndex } from "../shared/wikilinks";
import { DAY, parseStoryTime } from "../shared/storyTime";
import { arrangeTimeline, findClashes, sceneOrderNumbers } from "./timeline";

function card(id: string, when: string, patch: Partial<SceneMeta> = {}): SceneMeta {
  const parsed = parseStoryTime(when);
  return {
    id, project_id: "p", chapter_id: "c", title: id, summary: "", pov: "", location: "", characters: "",
    status: "planned", position: 0, in_text: false, word_count: 0, excerpt: "", passage_index: null,
    unconfirmed: false, unlinked_at: null, merged_into: null, created_at: "", updated_at: "",
    story_time: when, story_duration: "", story_kind: parsed?.kind ?? null, story_at: parsed?.at ?? null,
    story_precision: parsed?.precision ?? null, story_minutes: null, threads: [], payoffs: [], ...patch,
  };
}

describe("arrangeTimeline", () => {
  it("indexes scene numbers by position within each chapter without changing input order", () => {
    const scenes = [
      card("second", "Day 2", { position: 1 }),
      card("first", "Day 1", { position: 0 }),
      card("other-chapter", "Day 1", { chapter_id: "d", position: 0 }),
      card("unassigned", "Day 1", { chapter_id: null }),
    ];
    const numbers = sceneOrderNumbers(scenes);
    expect([numbers.get("first"), numbers.get("second"), numbers.get("other-chapter"), numbers.get("unassigned")])
      .toEqual([1, 2, 1, undefined]);
    expect(scenes.map((scene) => scene.id)).toEqual(["second", "first", "other-chapter", "unassigned"]);
  });

  it("sorts by story time, breaks ties in reading order and marks flashbacks", () => {
    const scenes = [
      card("later", "Day 3", { position: 0 }),
      card("past", "Day 1", { position: 1 }),
      card("tie", "Day 3", { chapter_id: "d", position: 0 }),
      card("unassigned", "Day 2", { chapter_id: null }),
    ];
    const timeline = arrangeTimeline(scenes, ["c", "d"]);
    expect(timeline.rows.map((row) => [row.scene.id, row.reading])).toEqual([["past", 1], ["unassigned", -1], ["later", 0], ["tie", 2]]);
    expect([...timeline.jumps]).toEqual(["later"]);
    expect(arrangeTimeline([scenes[1], scenes[2]], ["c", "d"]).jumps.size).toBe(0);
    expect(scenes.map((scene) => scene.id)).toEqual(["later", "past", "tie", "unassigned"]);
  });

  describe("findClashes", () => {
    const at = (id: string, when: string, patch: Partial<SceneMeta> = {}) =>
      card(id, when, { pov: "Mara", location: id, ...patch });
    const clashes = (scenes: SceneMeta[]) => findClashes(arrangeTimeline(scenes, ["c"]));

    it("reports each overlapping pair once with trimmed case-insensitive POVs and locations", () => {
      const result = clashes([
        at("Harbour", "Day 3, evening", { pov: " Mara ", story_minutes: 120 }),
        at("Lighthouse", "Day 3, 20:00", { pov: "mara", story_minutes: 30 }),
        at("Road", "Day 3, 20:15"),
      ]);
      expect(result.map(({ pov, a, b }) => [pov, a.scene.id, b.scene.id])).toEqual([
        ["Mara", "Harbour", "Lighthouse"], ["Mara", "Harbour", "Road"], ["mara", "Lighthouse", "Road"],
      ]);
    });

    it.each([
      ["same place", { location: " HARBOUR " }],
      ["different POV", { pov: "Ivo" }],
      ["empty POV", { pov: " " }],
      ["empty place", { location: " " }],
      ["unread time", { story_time: "Before the war" }],
      ["empty time", { story_time: "" }],
      ["other kind", { story_time: "1888-06-14" }],
      ["touching duration", { story_time: "Day 3, 21:00", story_minutes: 30 }],
      ["instant at end", { story_time: "Day 3, 21:00" }],
    ] as [string, Partial<SceneMeta>][])("does not flag %s", (_label, patch) => {
      expect(clashes([at("Harbour", "Day 3, evening", { story_minutes: 120 }), at("Lighthouse", "Day 3, 20:00", patch)])).toEqual([]);
    });

    it("clashes whole days with anything that day, but not the next midnight", () => {
      expect(clashes([at("Harbour", "Day 3"), at("Lighthouse", "Day 3, 23:59")])).toHaveLength(1);
      expect(clashes([at("Harbour", "Day 3"), at("Lighthouse", "Day 4, midnight")])).toEqual([]);
    });

    it("clashes simultaneous instants, but not distinct instants or touching durations", () => {
      expect(clashes([at("Harbour", "Day 3, evening"), at("Lighthouse", "Day 3, 19:00")])).toHaveLength(1);
      expect(clashes([at("Harbour", "Day 3, evening"), at("Lighthouse", "Day 3, 19:01")])).toEqual([]);
      expect(clashes([at("Harbour", "Day 3, 19:00", { story_minutes: 60 }), at("Lighthouse", "Day 3, 20:00", { story_minutes: 60 })])).toEqual([]);
    });
  });

  it("uses the majority kind, keeps unread and other-kind cards unplaced, and resolves ties by reading order", () => {
    const date = card("date", "1888-06-14");
    const scenes = [date, card("one", "Day 1", { position: 1 }), card("two", "Day 2", { position: 2 }),
      card("empty", ""), card("unread", "Before the war", { chapter_id: null })];
    const timeline = arrangeTimeline(scenes, ["c"]);
    expect(timeline.kind).toBe("day");
    expect(timeline.unplaced.map(({ scene, reason }) => [scene.id, reason])).toEqual([
      ["date", "other-kind"], ["empty", "none"], ["unread", "unread"],
    ]);
    expect(arrangeTimeline(scenes.slice(0, 2), ["c"]).kind).toBe("date");
    expect(arrangeTimeline([], []).kind).toBeNull();
  });

  it("orders lanes by first story appearance with no POV last, and computes durations, days and instants", () => {
    const timeline = arrangeTimeline([
      card("day", "Day 1"), card("part", "Day 2, evening", { pov: "Mara", story_minutes: 120 }),
      card("instant", "Day 3, 10:00", { pov: "Ivo" }), card("again", "Day 4", { pov: "Mara" }),
    ], ["c"]);
    expect(timeline.lanes.map((lane) => lane.name)).toEqual(["Mara", "Ivo", ""]);
    expect(timeline.rows.map((row) => row.end - row.start)).toEqual([DAY, 120, 0, DAY]);
  });

  describe("with a Story Guide", () => {
    const entry = (id: string, name: string, aliases: string[]): BibleEntry =>
      ({ id, project_id: "p", kind: "character", name, aliases, body: "", created_at: "", updated_at: "" }) as BibleEntry;
    const resolve = nameResolver(guideIndex([entry("mara", "Mara Hale", ["Mara"]), entry("quay", "The quay", ["Harbour"])], []));

    it("gives one person one lane, under the entry's name", () => {
      const scenes = [card("a", "Day 1", { pov: "Mara" }), card("b", "Day 2", { pov: "mara hale" }), card("c", "Day 3", { pov: "tom" }), card("d", "Day 4", { pov: "Tom" })];
      expect(arrangeTimeline(scenes, ["c"], resolve).lanes).toEqual([{ key: "mara", name: "Mara Hale" }, { key: "tom", name: "tom" }]);
      expect(arrangeTimeline(scenes, ["c"]).lanes).toHaveLength(3);
    });

    it("finds a clash across two names for one person, and none between two names for one place", () => {
      const at = (location: string) => arrangeTimeline([
        card("a", "Day 1", { pov: "Mara", location: "Harbour" }), card("b", "Day 1", { pov: "Mara Hale", location }),
      ], ["c"], resolve);
      expect(findClashes(at("Lighthouse"), resolve).map(({ pov, a, b }) => [pov, a.scene.id, b.scene.id])).toEqual([["Mara Hale", "a", "b"]]);
      expect(findClashes(at("the quay"), resolve)).toEqual([]);
      expect(findClashes(at("Lighthouse"))).toEqual([]);
    });
  });
});

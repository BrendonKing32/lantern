import { describe, expect, it } from "vitest";
import type { SceneMeta } from "../shared/types";
import { DAY, parseStoryTime } from "../shared/storyTime";
import { arrangeTimeline } from "./timeline";

function card(id: string, when: string, patch: Partial<SceneMeta> = {}): SceneMeta {
  const parsed = parseStoryTime(when);
  return {
    id, project_id: "p", chapter_id: "c", title: id, summary: "", pov: "", location: "",
    status: "planned", position: 0, in_text: false, word_count: 0, excerpt: "", passage_index: null,
    unconfirmed: false, unlinked_at: null, merged_into: null, created_at: "", updated_at: "",
    story_time: when, story_duration: "", story_kind: parsed?.kind ?? null, story_at: parsed?.at ?? null,
    story_precision: parsed?.precision ?? null, story_minutes: null, ...patch,
  };
}

describe("arrangeTimeline", () => {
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
    expect(timeline.lanes).toEqual(["Mara", "Ivo", ""]);
    expect(timeline.rows.map((row) => row.end - row.start)).toEqual([DAY, 120, 0, DAY]);
  });
});

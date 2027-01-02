import { describe, expect, it } from "vitest";
import type { SeriesTimeline, SeriesTimelineScene } from "./types";
import { arrangeSeriesTimeline } from "./seriesTimeline";

const books = [
  { id: "one", title: "One", book: 1, archived: false },
  { id: "two", title: "Two", book: 2, archived: false },
];
// Chapter positions are per novel; c1/c2 are in "one", d1 in "two".
const chapters = [
  { id: "c1", project_id: "one", title: "Arrival", position: 0 },
  { id: "c2", project_id: "one", title: "Storm", position: 1 },
  { id: "d1", project_id: "two", title: "Return", position: 0 },
];

function scene(id: string, project_id: string, chapter_id: string | null, position: number, story_time: string): SeriesTimelineScene {
  return { id, project_id, chapter_id, title: id, summary: "", pov: "", location: "", characters: "", position, story_time, story_minutes: null };
}

const arrange = (scenes: SeriesTimelineScene[]) =>
  arrangeSeriesTimeline({ books, archived_left_out: 0, chapters, scenes, own_names: [] } satisfies SeriesTimeline);
const ids = (events: { scene: { id: string } }[]) => events.map((e) => e.scene.id);

describe("series timeline", () => {
  it("sorts calendar dates across novels by story time, keeping the writer's words beside Lantern's reading", () => {
    const t = arrange([
      scene("late", "one", "c1", 0, "14 June 1890"),
      scene("early", "two", "d1", 0, "1888-06-14 9pm"),
    ]);
    expect(ids(t.dated)).toEqual(["early", "late"]);
    expect(t.dated[0]).toMatchObject({
      book: { id: "two", book: 2 },
      chapter: { id: "d1", title: "Return", number: 1 },
      sceneNumber: 1,
      normalized: "Thursday 14 June 1888, 21:00",
      scene: { story_time: "1888-06-14 9pm" },
    });
  });

  it("breaks ties by book order, then chapter order, then scene order", () => {
    const t = arrange([
      scene("two-first", "two", "d1", 0, "1 May 1890"),
      scene("one-ch2", "one", "c2", 0, "1 May 1890"),
      scene("one-ch1-b", "one", "c1", 1, "1 May 1890"),
      scene("one-ch1-a", "one", "c1", 0, "May 1, 1890"),
    ]);
    expect(ids(t.dated)).toEqual(["one-ch1-a", "one-ch1-b", "one-ch2", "two-first"]);
    expect(t.dated.map((e) => e.sceneNumber)).toEqual([1, 2, 1, 1]);
  });

  it("keeps each novel's day numbers to itself instead of matching them across novels", () => {
    const t = arrange([
      scene("one-day5", "one", "c1", 0, "Day 5"),
      scene("two-day1", "two", "d1", 0, "Day 1"),
      scene("one-day2", "one", "c2", 0, "day two, evening"),
    ]);
    expect(t.dated).toEqual([]);
    expect(t.days.map((g) => [g.book.id, ids(g.events)])).toEqual([
      ["one", ["one-day2", "one-day5"]],
      ["two", ["two-day1"]],
    ]);
    expect(t.days[0].events[0].normalized).toBe("Day 2, 19:00");
  });

  it("lists unknown and unreadable times under No story time, in book and reading order", () => {
    const t = arrange([
      scene("two-none", "two", "d1", 0, ""),
      scene("unplaced", "one", null, 0, "the next morning"),
      scene("one-ch2", "one", "c2", 0, "  "),
      scene("one-ch1", "one", "c1", 0, "Thursday 15 June 1888"), // the wrong weekday: unreadable
      scene("dated", "one", "c1", 1, "15 June 1888"),
    ]);
    expect(ids(t.unknown)).toEqual(["one-ch1", "one-ch2", "unplaced", "two-none"]);
    expect(t.unknown.find((e) => e.scene.id === "unplaced")).toMatchObject({ chapter: null, sceneNumber: null, time: null, normalized: null });
    expect(ids(t.dated)).toEqual(["dated"]);
  });

  it("is empty for an empty series or one with no cards", () => {
    expect(arrangeSeriesTimeline({ books: [], archived_left_out: 0, chapters: [], scenes: [], own_names: [] })).toEqual({ dated: [], days: [], unknown: [] });
    expect(arrange([])).toEqual({ dated: [], days: [], unknown: [] });
  });
});

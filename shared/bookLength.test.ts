import { describe, expect, it } from "vitest";
import { bookLength, lengthsAt, zoneCalendar, type LengthChapter, type LengthCopy, type LengthMilestone } from "./bookLength";

const at = (day: string, time = "12:00") => `${day}T${time}:00.000Z`;
const chapter = (id: string, words: number, over: Partial<LengthChapter> = {}): LengthChapter => ({
  id, word_count: words, version: 9, created_at: at("2026-03-01"), updated_at: at("2026-03-05"), deleted_at: null, ...over,
});
const copy = (chapter_id: string, created_at: string, word_count: number, version = Date.parse(created_at)): LengthCopy => ({
  chapter_id, created_at, word_count, version,
});
const grow = (chapters: LengthChapter[], copies: LengthCopy[], over: { now?: string; timeZone?: string; created?: string; milestones?: LengthMilestone[] } = {}) =>
  bookLength({
    projectCreatedAt: over.created ?? at("2026-03-01"), chapters, copies, milestones: over.milestones ?? [],
    timeZone: over.timeZone ?? "UTC", now: Date.parse(over.now ?? at("2026-03-05", "20:00")),
  });
const words = (...args: Parameters<typeof grow>) => grow(...args).points.map((point) => point.words);

describe("the book's length by day", () => {
  it("takes each day's last text, with several saves in a day and a day with none", () => {
    const copies = [
      copy("a", at("2026-03-01", "13:00"), 50), copy("a", at("2026-03-01", "14:00"), 120),
      // Nothing on the 2nd. The first copy on the 3rd is how the 1st ended.
      copy("a", at("2026-03-03", "09:00"), 300), copy("a", at("2026-03-03", "10:00"), 350), copy("a", at("2026-03-04", "09:00"), 500),
    ];
    expect(grow([chapter("a", 620)], copies)).toEqual({
      bucket: "day", since: "2026-03-01", milestones: [], months: [{ month: "2026-03", words: 620 }],
      points: [["01", 300], ["02", 300], ["03", 500], ["04", 620], ["05", 620]].map(([day, n]) => ({ day: `2026-03-${day}`, words: n })),
    });
  });

  it("counts a deleted chapter only for the days it was live", () => {
    const gone = chapter("b", 200, { created_at: at("2026-03-02"), updated_at: at("2026-03-02"), deleted_at: at("2026-03-04") });
    expect(words([chapter("a", 100), gone], [copy("a", at("2026-03-01", "13:00"), 100)])).toEqual([100, 300, 300, 100, 100]);
  });

  it("counts an imported chapter whole from the day it came in", () => {
    const imported = chapter("b", 5000, { version: 0, created_at: at("2026-03-03"), updated_at: at("2026-03-03") });
    expect(words([chapter("a", 100), imported], [copy("a", at("2026-03-01", "13:00"), 100)])).toEqual([100, 100, 5100, 5100, 5100]);
    // And the same once it has been edited.
    expect(words([{ ...imported, version: 1, word_count: 5200, updated_at: at("2026-03-05") }], [copy("b", at("2026-03-05", "08:00"), 5000, 0)]))
      .toEqual([5000, 5000, 5200]);
  });

  it("follows a restore from History down and back up", () => {
    const copies = [copy("a", at("2026-03-02"), 400), copy("a", at("2026-03-03"), 900), copy("a", at("2026-03-04"), 400)];
    expect(words([chapter("a", 900)], copies)).toEqual([400, 900, 400, 900, 900]);
  });

  it("starts a chapter with no copies at its last save, as its text was blank until then", () => {
    const filled = chapter("b", 3000, { version: 1, updated_at: at("2026-03-04") });
    expect(words([filled], [])).toEqual([0, 0, 0, 3000, 3000]);
    // Restored from a ZIP: no copies and never saved here, so its first date is all that is known.
    expect(words([{ ...filled, version: 0 }], [])).toEqual([3000, 3000, 3000, 3000, 3000]);
  });

  it("stays level across a split and a join", () => {
    // Split at noon on the 3rd: 1,000 words into 600 and 400. Joined again on the 5th.
    const copies = [copy("a", at("2026-03-03"), 1000, 4), copy("a", at("2026-03-05"), 600, 5)];
    const second = chapter("b", 400, { version: 1, created_at: at("2026-03-03"), updated_at: at("2026-03-03"), deleted_at: at("2026-03-05") });
    expect(words([chapter("a", 1000), second], copies)).toEqual([1000, 1000, 1000, 1000, 1000]);
  });

  it("doesn't take writing that was never saved for the chapter's length", () => {
    // A replacement keeps the saved text and then the unsaved writing, both as copies of version 3.
    const unsaved = [copy("a", at("2026-03-04", "09:00"), 500, 3), copy("a", at("2026-03-04", "09:01"), 800, 3)];
    expect(words([chapter("a", 810)], unsaved)).toEqual([500, 500, 500, 810, 810]);
    // Even when a day ends between the two.
    expect(words([chapter("a", 810)], [copy("a", at("2026-03-03", "23:59"), 500, 3), copy("a", at("2026-03-04", "00:00"), 800, 3)]))
      .toEqual([500, 500, 500, 810, 810]);
    // The same version number in another chapter is another text.
    expect(lengthsAt([chapter("a", 1), chapter("b", 1)], [copy("a", at("2026-03-04"), 10, 3), copy("b", at("2026-03-04"), 20, 3)], [Date.parse(at("2026-03-03"))])).toEqual([30]);
  });

  it("begins at the later of the novel's and its first chapter's dates", () => {
    expect(grow([chapter("a", 10, { created_at: at("2020-01-01"), version: 0 })], []).since).toBe("2026-03-01");
    expect(grow([chapter("a", 10, { created_at: at("2026-03-04") })], []).since).toBe("2026-03-04");
    expect(grow([], []).points).toHaveLength(5);
    // Dates from a file can be anything.
    expect(grow([chapter("a", 10, { created_at: "long ago", version: 0 })], [], { created: "then" }).points).toEqual([{ day: "2026-03-05", words: 10 }]);
    expect(grow([chapter("a", 10, { version: 0 })], [], { created: at("2030-01-01") }).points).toEqual([{ day: "2026-03-05", words: 10 }]);
  });

  it("puts milestones on their day, at their own length", () => {
    const milestones = [{ id: "m", name: "First draft", word_count: 777, created_at: at("2026-03-02", "23:30") }];
    expect(grow([chapter("a", 1)], [], { milestones, timeZone: "Europe/Paris" }).milestones).toEqual([{ id: "m", name: "First draft", day: "2026-03-03", words: 777 }]);
  });
});

describe("weeks and months", () => {
  const old = (created: string) => chapter("a", 1000, { created_at: at(created) });
  it("goes by day up to 400 points, then by week, always ending today", () => {
    const byDay = grow([old("2025-01-30")], [], { created: at("2025-01-30") });
    expect([byDay.bucket, byDay.points.length]).toEqual(["day", 400]);
    const byWeek = grow([old("2025-01-29")], [copy("a", at("2025-02-06"), 40), copy("a", at("2026-03-04"), 900)], { created: at("2025-01-29") });
    expect(byWeek.bucket).toBe("week");
    expect(byWeek.points.slice(0, 3)).toEqual([{ day: "2025-01-29", words: 40 }, { day: "2025-02-05", words: 40 }, { day: "2025-02-12", words: 900 }]);
    expect(byWeek.points.slice(-2)).toEqual([{ day: "2026-03-04", words: 1000 }, { day: "2026-03-05", words: 1000 }]);
    expect(byWeek.points).toHaveLength(59);
  });

  it("gives each month's last day, not the nearest point's", () => {
    const length = grow([old("2025-01-29")], [copy("a", at("2025-02-01", "00:10"), 40), copy("a", at("2025-02-28", "23:50"), 70), copy("a", at("2025-03-01", "00:10"), 80)], { created: at("2025-01-29") });
    expect(length.months).toHaveLength(15);
    expect(length.months.slice(0, 3)).toEqual([{ month: "2025-01", words: 40 }, { month: "2025-02", words: 80 }, { month: "2025-03", words: 1000 }]);
  });
});

describe("the writer's time zone", () => {
  const start = (zone: string, day: string) => new Date(zoneCalendar(zone).startOf(day)).toISOString();

  it("finds where a day begins when the clocks change", () => {
    expect(start("Europe/London", "2026-03-29")).toBe("2026-03-29T00:00:00.000Z");
    expect(start("Europe/London", "2026-03-30")).toBe("2026-03-29T23:00:00.000Z");
    expect(start("Europe/London", "2026-10-26")).toBe("2026-10-26T00:00:00.000Z");
    expect(start("America/New_York", "2026-03-09")).toBe("2026-03-09T04:00:00.000Z");
    expect(start("Asia/Kathmandu", "2026-03-09")).toBe("2026-03-08T18:15:00.000Z");
  });

  it("copes with a midnight that is skipped or comes twice, and a day that never was", () => {
    expect(start("America/Sao_Paulo", "2018-11-04")).toBe("2018-11-04T03:00:00.000Z"); // 00:00 became 01:00
    expect(start("Africa/Cairo", "2024-04-26")).toBe("2024-04-25T22:00:00.000Z");
    expect(start("America/Sao_Paulo", "2018-02-18")).toBe("2018-02-18T03:00:00.000Z"); // 24:00 became 23:00
    expect(start("America/Havana", "2026-11-01")).toBe("2026-11-01T04:00:00.000Z"); // 01:00 became 00:00
    expect(start("Pacific/Apia", "2011-12-30")).toBe(start("Pacific/Apia", "2011-12-31"));
    const apia = grow([chapter("a", 5, { created_at: at("2011-12-28") })], [], { created: at("2011-12-28"), now: at("2012-01-01"), timeZone: "Pacific/Apia" });
    expect(apia.points.map((point) => point.day)).toEqual(["2011-12-28", "2011-12-29", "2011-12-31", "2012-01-01", "2012-01-02"]);
  });

  it("puts a save in the day it was in there", () => {
    // 23:30 on the 29th in London, an hour after the clocks went forward: 22:30 UTC. The next is 00:30 on the 30th.
    const copies = [copy("a", at("2026-03-29", "22:30"), 100), copy("a", at("2026-03-29", "23:30"), 200)];
    const over = { created: at("2026-03-28"), now: at("2026-03-30", "12:00") };
    expect(words([chapter("a", 300, { created_at: at("2026-03-28") })], copies, { ...over, timeZone: "Europe/London" })).toEqual([100, 200, 300]);
    expect(words([chapter("a", 300, { created_at: at("2026-03-28") })], copies, over)).toEqual([100, 300, 300]);
  });

  it("ends on the writer's today, ahead of or behind UTC", () => {
    const last = (timeZone: string) => grow([chapter("a", 42)], [], { timeZone, now: at("2026-03-05", "11:30") }).points.at(-1);
    expect(last("Pacific/Kiritimati")).toEqual({ day: "2026-03-06", words: 42 });
    expect(last("Pacific/Pago_Pago")).toEqual({ day: "2026-03-05", words: 42 });
    expect(grow([chapter("a", 42)], [], { timeZone: "Pacific/Pago_Pago", now: at("2026-03-05", "10:30") }).points.at(-1)!.day).toBe("2026-03-04");
  });

  it("refuses a zone that doesn't exist", () => {
    expect(() => zoneCalendar("Middle/Earth")).toThrow(RangeError);
  });
});

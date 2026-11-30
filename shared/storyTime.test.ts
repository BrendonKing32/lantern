import { describe, expect, it } from "vitest";
import { DAY, formatStoryTime, parseDuration, parseStoryTime } from "./storyTime";

const read = (text: string) => {
  const t = parseStoryTime(text);
  return t && formatStoryTime(t);
};

describe("story times", () => {
  it("reads dates in the common forms, with the right day of the week", () => {
    for (const text of ["1888-06-14", "14 June 1888", "14th June 1888", "June 14, 1888", "june 14 1888", "14 Jun 1888",
      "Thursday 14 June 1888", "Thu, 14 June 1888", "14 June 1888."]) {
      expect(read(text)).toBe("Thursday 14 June 1888");
    }
    expect(parseStoryTime("1888-06-14")).toEqual({ kind: "date", at: (Date.UTC(1888, 5, 14) - new Date("0001-01-01T00:00:00Z").getTime()) / 60000, precision: "day" });
  });

  it("leaves a date with the wrong weekday, an impossible day or an unknown month unplaced", () => {
    for (const text of ["Wednesday 14 June 1888", "1900-02-29", "31 April 2020", "14 Juno 1888", "0000-01-01", "2020-13-01", "Monday 14 Juno 1888"]) {
      expect(parseStoryTime(text)).toBeNull();
    }
    expect(read("2000-02-29")).toBe("Tuesday 29 February 2000");
  });

  it("covers the calendar's edges", () => {
    expect(parseStoryTime("0001-01-01")).toEqual({ kind: "date", at: 0, precision: "day" });
    expect(read("0001-01-01")).toBe("Monday 1 January 1");
    expect(read("9999-12-31")).toBe("Friday 31 December 9999");
    expect(parseStoryTime("10000-01-01")).toBeNull();
  });

  it("reads day numbers, in figures or words, ignoring what follows", () => {
    expect(parseStoryTime("Day 3")).toEqual({ kind: "day", at: 2 * DAY, precision: "day" });
    expect(read("day three")).toBe("Day 3");
    expect(read("Day twenty")).toBe("Day 20");
    expect(read("Day 3 of the voyage")).toBe("Day 3");
    for (const text of ["Day", "Day zero", "Day 0", "day twentyone", "Days 3"]) expect(parseStoryTime(text)).toBeNull();
  });

  it("reads clock times and parts of the day after a date or day", () => {
    expect(read("Day 3, 21:30")).toBe("Day 3, 21:30");
    expect(read("Day 3 9:30 pm")).toBe("Day 3, 21:30");
    expect(read("Day 3, 9pm")).toBe("Day 3, 21:00");
    expect(read("Day 3, 12am")).toBe("Day 3, 00:00");
    expect(read("Day 3, 12 p.m.")).toBe("Day 3, 12:00");
    expect(read("Day 3, 12 pm")).toBe("Day 3, 12:00");
    expect(read("14 June 1888, 07:05")).toBe("Thursday 14 June 1888, 07:05");
    const parts = { dawn: "06:00", morning: "09:00", noon: "12:00", midday: "12:00", afternoon: "15:00", dusk: "18:00", evening: "19:00", night: "22:00", midnight: "00:00" };
    for (const [word, time] of Object.entries(parts)) {
      expect(parseStoryTime(`Day 2, ${word}`)).toMatchObject({ precision: "part" });
      expect(read(`Day 2, ${word}`)).toBe(`Day 2, ${time}`);
    }
    expect(parseStoryTime("Day 2, 25:00")).toBeNull();
    expect(parseStoryTime("Day 2, 13pm")).toBeNull();
    expect(parseStoryTime("Day 2, 9:30 pm")).toMatchObject({ precision: "minute" });
  });

  it("orders story times within their kind", () => {
    const at = (text: string) => parseStoryTime(text)!.at;
    expect(at("Day 2")).toBeLessThan(at("Day 2, evening"));
    expect(at("Day 2, evening")).toBeLessThan(at("Day 3"));
    expect(at("13 June 1888 21:00")).toBeLessThan(at("14 June 1888"));
    expect(at("31 December 1899")).toBeLessThan(at("1 January 1900"));
  });

  it("doesn't read things that aren't times", () => {
    for (const text of ["", "  ", "Before the war", "That summer", "June", "the 14th", "1888", "3", "Tuesday", "Day three hundred"]) {
      expect(parseStoryTime(text)).toBeNull();
    }
  });
});

describe("durations", () => {
  it("reads common durations in minutes", () => {
    expect(parseDuration("90 minutes")).toBe(90);
    expect(parseDuration("2 hours")).toBe(120);
    expect(parseDuration("1.5 hours")).toBe(90);
    expect(parseDuration("an hour")).toBe(60);
    expect(parseDuration("half an hour")).toBe(30);
    expect(parseDuration("a day")).toBe(DAY);
    expect(parseDuration("three days")).toBe(3 * DAY);
    expect(parseDuration("2 weeks")).toBe(14 * DAY);
    expect(parseDuration("1 hr")).toBe(60);
  });

  it("doesn't read anything else", () => {
    for (const text of ["", "a while", "0 hours", "two years", "hours"]) expect(parseDuration(text)).toBeNull();
  });
});

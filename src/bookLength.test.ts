import { describe, expect, it } from "vitest";
import type { BookLength } from "../shared/types";
import { biggestChange, changeLine, differenceLine, hasGrown, lengthTicks, placeNames, pointLine } from "./bookLength";
import { recordDay } from "./components/WritingRecords";

const length = (words: number[], bucket: BookLength["bucket"] = "day"): BookLength => ({
  bucket, points: words.map((n, i) => ({ day: `2025-03-${String(i + 1).padStart(2, "0")}`, words: n })), months: [], milestones: [], since: "2025-03-01",
});
const on = (day: number) => recordDay(`2025-03-0${day}`);

describe("what the line says", () => {
  it("says growth, a drop and no change as plainly as each other", () => {
    expect(changeLine(length([0, 4100, 82_400 - 4000, 82_400]))).toBe(`From 0 to 82,400 words since ${on(1)}. Biggest day's change: 74,300 words added on ${on(3)}.`);
    expect(changeLine(length([82_400, 60_000, 60_100]))).toBe(`From 82,400 to 60,100 words since ${on(1)}. Biggest day's change: 22,400 words removed on ${on(2)}.`);
    expect(changeLine(length([500, 500, 500]))).toBe(`500 words, the same as on ${on(1)}.`);
    expect(changeLine(length([500, 900, 500]))).toBe(`500 words, the same as on ${on(1)}. Biggest day's change: 400 words added on ${on(2)}.`);
    expect(changeLine(length([0, 1]))).toBe(`From 0 to 1 word since ${on(1)}. Biggest day's change: 1 word added on ${on(2)}.`);
  });

  it("speaks of weeks when the points are a week apart", () => {
    expect(changeLine(length([0, 10, 50], "week"))).toBe(`From 0 to 50 words since ${on(1)}. Biggest week's change: 40 words added in the week to ${on(3)}.`);
    expect(pointLine(length([0, 1200], "week"), 1)).toBe(`Week to ${on(2)}: 1,200 words`);
    expect(pointLine(length([0, 1200], "week"), 0)).toBe(`${on(1)}: 0 words`);
    expect(pointLine(length([0, 1]), 1)).toBe(`${on(2)}: 1 word`);
  });

  it("needs two days, and words on one of them", () => {
    expect(hasGrown(length([500]))).toBe(false);
    expect(hasGrown(length([0, 0, 0]))).toBe(false);
    expect(hasGrown(length([500, 0]))).toBe(true);
    expect(biggestChange(length([500]).points)).toBeNull();
  });

  it("compares milestones", () => {
    expect(differenceLine(1500, 200)).toBe("1,300 more than the one before");
    expect(differenceLine(200, 1500)).toBe("1,300 fewer than the one before");
    expect(differenceLine(200, 200)).toBe("the same as the one before");
  });
});

describe("the drawing", () => {
  it("marks round lengths from 0 to past the most", () => {
    expect(lengthTicks(82_400)).toEqual([0, 25_000, 50_000, 75_000, 100_000]);
    expect(lengthTicks(800)).toEqual([0, 200, 400, 600, 800]);
    expect(lengthTicks(3)).toEqual([0, 1, 2, 3]);
    expect(lengthTicks(9)).toEqual([0, 5, 10]);
    expect(lengthTicks(0)).toEqual([0, 1]);
  });

  it("leaves out names that would overlap, shortens long ones and keeps them inside", () => {
    const named = (id: string, x: number, name = "First draft") => ({ id, name, x });
    expect(placeNames([named("b", 110), named("a", 100), named("c", 300)], 50, 600).map((n) => n.id)).toEqual(["a", "c"]);
    const [edge] = placeNames([named("a", 600)], 50, 600);
    expect(edge.x).toBeLessThan(600 - 30);
    expect(placeNames([named("a", 300, "The one I sent to everybody at once")], 50, 600)[0].name).toBe("The one I sent to every…");
  });
});

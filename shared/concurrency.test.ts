import { describe, expect, it } from "vitest";
import { mapConcurrent } from "./concurrency";

describe("mapConcurrent", () => {
  it("preserves input order while respecting the concurrency limit", async () => {
    let active = 0;
    let maximum = 0;
    const result = await mapConcurrent([3, 2, 1, 0], 2, async (value) => {
      active++;
      maximum = Math.max(maximum, active);
      await new Promise((resolve) => setTimeout(resolve, value));
      active--;
      return value * 2;
    });

    expect(result).toEqual([6, 4, 2, 0]);
    expect(maximum).toBe(2);
  });

  it("rejects invalid limits", async () => {
    await expect(mapConcurrent([], 0, async () => 1)).rejects.toThrow(RangeError);
  });
});

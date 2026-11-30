import { describe, expect, it } from "vitest";
import { isFinished, percentThrough, stopExcerpt } from "./readingProgress";

describe("reading progress arithmetic", () => {
  it("turns offsets into whole percentages, clamped to the chapter", () => {
    expect(percentThrough(0, 200)).toBe(0);
    expect(percentThrough(81, 200)).toBe(41);
    expect(percentThrough(250, 200)).toBe(100);
    expect(percentThrough(10, 0)).toBe(0);
  });

  it("counts a reader as finished at 95% of the served text", () => {
    expect(isFinished(94, 100)).toBe(false);
    expect(isFinished(95, 100)).toBe(true);
    expect(isFinished(0, 0)).toBe(false);
  });

  it("takes the excerpt from the paragraph holding the offset", () => {
    const text = "First paragraph here.\n\nThe second paragraph is where the reader stopped reading entirely, because it was slow.\nThird.";
    expect(stopExcerpt(text, 0)).toBe("First paragraph here.");
    expect(stopExcerpt(text, text.indexOf("where"))).toBe("The second paragraph is where the reader stopped reading entirely, because it wa");
    expect(stopExcerpt(text, text.indexOf("\n\n") + 1)).toMatch(/^The second paragraph/);
    expect(stopExcerpt(text, text.length + 5)).toBe("Third.");
    expect(stopExcerpt("Only words.\n\n", 13)).toBe("Only words.");
    expect(stopExcerpt("", 0)).toBe("");
  });
});

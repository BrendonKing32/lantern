import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { BookLength } from "../../shared/types";

// Measuring the page needs a browser; drawn here at its starting width.
vi.mock("react", async (original) => ({ ...await original<typeof import("react")>(), useLayoutEffect: () => {} }));
const { BookGrowth, BookGrowthView } = await import("./BookGrowth");

const length: BookLength = {
  bucket: "day", since: "2025-03-01",
  points: [{ day: "2025-03-01", words: 100 }, { day: "2025-03-02", words: 900 }],
  months: [{ month: "2025-03", words: 900 }],
  milestones: [{ id: "m", name: "First <draft>", day: "2025-03-01", words: 90 }, { id: "n", name: "Second", day: "2025-03-02", words: 890 }],
};
const view = (over: Partial<BookLength> = {}, target: number | null = null) =>
  renderToStaticMarkup(<BookGrowthView length={{ ...length, ...over }} target={target} />);

describe("How the book grew", () => {
  it("draws the line and says it in words and as a list", () => {
    const html = view();
    expect(html).toContain("From 100 to 900 words since");
    expect(html).toMatch(/role="slider"[^>]*aria-valuemax="1"[^>]*aria-valuenow="1"[^>]*aria-valuetext="[^"]*: 900 words"/);
    expect(html.match(/class="book-growth-milestone"/g)).toHaveLength(3); // two, and the key
    expect(html).toContain("800 more than the one before");
    expect(html).toContain("2025 so far · 900 words");
    expect(html).not.toContain("book-growth-target");
  });

  it("marks a target, even one above the line", () => {
    expect(view({}, 5000)).toContain("Target: 5,000 words");
    expect(view({}, 5000)).toContain(">6,000<");
  });

  it("waits for two days of writing, and for a connection", () => {
    expect(view({ points: length.points.slice(0, 1) })).toContain("Come back after a few days of writing to see how the book grows.");
    expect(renderToStaticMarkup(<BookGrowth projectId="p" offline target={null} />)).toContain("needs a connection");
    expect(renderToStaticMarkup(<BookGrowth projectId="p" offline={false} target={null} />)).toContain("Working out the book&#x27;s length…");
  });
});

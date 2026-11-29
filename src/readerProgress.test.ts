import { describe, expect, it, vi } from "vitest";
import { offsetAtHeight, ProgressReporter, PROGRESS_INTERVAL_MS, readerKeyFor, type ManuscriptBox } from "./readerProgress";

const text = {} as Node;
const box: ManuscriptBox = { rect: { top: 100, bottom: 1100, left: 0, right: 600, height: 1000 }, textNode: text, length: 5000 };

describe("reader page progress", () => {
  it("uses the caret under the point when the browser offers one", () => {
    expect(offsetAtHeight({ caretPositionFromPoint: () => ({ offsetNode: text, offset: 1234 }) }, box, 400)).toBe(1234);
    expect(offsetAtHeight({ caretRangeFromPoint: () => ({ startContainer: text, startOffset: 987 }) }, box, 400)).toBe(987);
  });

  it("falls back to the fraction of the manuscript above the point", () => {
    expect(offsetAtHeight({}, box, 600)).toBe(2500);
    expect(offsetAtHeight({ caretPositionFromPoint: () => ({ offsetNode: {} as Node, offset: 3 }) }, box, 350)).toBe(1250);
    expect(offsetAtHeight({ caretPositionFromPoint: () => null }, box, 350)).toBe(1250);
    expect(offsetAtHeight({}, box, 50)).toBe(0);
    expect(offsetAtHeight({}, box, 2000)).toBe(5000);
    expect(offsetAtHeight({}, { ...box, length: 0 }, 600)).toBe(0);
  });

  it("sends growth at most every 15 seconds, and the rest when the page is hidden", () => {
    let now = 0;
    const timers: Array<{ fn: () => void; at: number }> = [];
    const send = vi.fn();
    const reporter = new ProgressReporter(send, () => now, (fn, ms) => { timers.push({ fn, at: now + ms }); return timers.length as never; }, () => { timers.length = 0; });
    reporter.seen(100);
    expect(send).toHaveBeenLastCalledWith(100, false);
    now = 1000;
    reporter.seen(50);
    reporter.seen(200);
    reporter.seen(300);
    expect(send).toHaveBeenCalledTimes(1);
    expect(timers).toHaveLength(1);
    now = timers[0].at;
    timers.shift()!.fn();
    expect(send).toHaveBeenLastCalledWith(300, false);
    now += 2000;
    reporter.seen(400);
    reporter.flush(true);
    expect(send).toHaveBeenLastCalledWith(400, true);
    reporter.flush(true);
    expect(send).toHaveBeenCalledTimes(3);
    expect(now).toBeGreaterThanOrEqual(PROGRESS_INTERVAL_MS);
  });

  it("keeps one reader key per link, or one for the page when storage fails", () => {
    const saved = new Map<string, string>();
    const storage = { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => { saved.set(k, v); } };
    expect(readerKeyFor("t", storage, () => "first")).toBe("first");
    expect(readerKeyFor("t", storage, () => "second")).toBe("first");
    expect(saved.get("lantern:reader:t")).toBe("first");
    const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => {} };
    expect(readerKeyFor("t", broken, () => "page-only")).toBe("page-only");
  });
});

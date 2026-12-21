import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ReviewBar, reviewKey, type ReviewBarProps } from "./ReviewBar";

const noop = () => {};
const render = (over: Partial<ReviewBarProps> = {}) =>
  renderToStaticMarkup(
    <ReviewBar label="Grammar" current={2} count={14} empty="No problems left." onPrevious={noop} onNext={noop} onClose={noop} {...over} />,
  );

describe("review bar", () => {
  it("shows where the writer is, the message and the actions", () => {
    const html = render({ children: "Spelling: check this", actions: [{ name: "received", run: noop }, { name: "Ignore", quiet: true, run: noop }] });
    expect(html).toContain('aria-label="Grammar"');
    expect(html).toContain("3 of 14");
    expect(html).toContain("Spelling: check this");
    expect(html).toMatch(/review-bar-fix">received</);
    expect(html).toMatch(/btn-quiet">Ignore</);
    expect(html).not.toContain("disabled");
  });

  it("counts the marks before one is current", () => {
    expect(render({ current: null })).toContain("14 marked");
  });

  it("says so when there is nothing to step through", () => {
    const html = render({ current: null, count: 0, children: "stale" });
    expect(html).toContain("No problems left.");
    expect(html).not.toContain("stale");
    expect(html.match(/disabled/g)).toHaveLength(2);
  });

  it("steps with F8 and closes with Escape, leaving other shortcuts alone", () => {
    const key = (k: string, over = {}) => reviewKey({ key: k, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, ...over });
    expect([key("F8"), key("F8", { shiftKey: true }), key("Escape"), key("a"), key("F8", { ctrlKey: true })])
      .toEqual(["next", "previous", "close", null, null]);
    expect(reviewKey({ key: "Escape", shiftKey: false, altKey: false, ctrlKey: false, metaKey: false }, true)).toBe("close-options");
  });
});

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { JoinPlan } from "../splitJoin";
import { JoinChaptersDialog, SplitChapterDialog, type Progress } from "./SplitJoinDialog";

const ready: Progress = { busy: false, locked: false, error: null };
const noop = () => {};
const split = (progress = ready) => renderToStaticMarkup(
  <SplitChapterDialog title="The ferry" plan={{ at: 9, before: "A gull cried.", after: "Mara waited." }} progress={progress} onSplit={noop} onCancel={noop} />,
);
const join = (plan: Partial<JoinPlan> = {}, progress = ready) => renderToStaticMarkup(
  <JoinChaptersDialog first="The ferry" next="Low water" plan={{ hasBoth: true, heading: null, merging: null, ...plan }} progress={progress} onJoin={noop} onCancel={noop} />,
);

describe("split dialog", () => {
  it("shows both sides of the cut and an empty title", () => {
    const html = split();
    expect(html).toContain("<dt>This chapter ends</dt><dd>A gull cried.</dd>");
    expect(html).toContain("<dt>The new chapter begins</dt><dd>Mara waited.</dd>");
    expect(html).toMatch(/placeholder="Untitled chapter"[^>]* value=""/);
  });

  it("can't be sent twice or changed while it waits, or changed once it may have happened", () => {
    expect(split({ busy: true, locked: false, error: null })).toMatch(/<button type="submit"[^>]*aria-disabled="true">Splitting…/);
    const html = split({ busy: false, locked: true, error: "Lantern didn't hear back." });
    expect(html).toContain('readOnly=""');
    expect(html).toContain('role="alert"');
    expect(html).toMatch(/<button type="submit"[^>]*aria-disabled="false">Split</);
  });
});

describe("join dialog", () => {
  it("says what happens to the second chapter, with a scene break ticked", () => {
    const html = join({ merging: { kept: "The pier", dropped: "The tide" } });
    expect(html).toContain("“Low water” goes to <strong>Recently deleted</strong>, and its text, scene cards and notes go to the end of “The ferry”.");
    expect(html).toMatch(/type="checkbox"[^>]*checked=""/);
    // Only without a break do two scenes become one.
    expect(html).not.toContain("The tide");
    expect(html).not.toContain("heading");
  });

  it("says a heading stays, and asks about a break only between two texts", () => {
    expect(join({ heading: "Low tide" })).toContain("“Low water” starts with its own heading, “Low tide”. It stays in the text.");
    expect(join({ hasBoth: false })).not.toContain("checkbox");
  });
});

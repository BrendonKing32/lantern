import { renderToStaticMarkup } from "react-dom/server";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChapterMeta, SceneMeta } from "../../shared/types";
import { TimelineView } from "./TimelineView";

vi.mock("react", { spy: true });

const chapter: ChapterMeta = {
  id: "c", project_id: "p", title: "Arrival", synopsis: "", position: 0, word_count: 3,
  version: 1, updated_at: "", act_id: null, revision_status: "drafting",
};
const card: SceneMeta = {
  id: "s", project_id: "p", chapter_id: "c", title: "Landing", summary: "Mara arrives.", pov: "Mara", location: "Harbour", characters: "",
  status: "planned", position: 0, in_text: true, word_count: 3, excerpt: "", passage_index: 0,
  unconfirmed: false, unlinked_at: null, merged_into: null, story_time: "Day 1", story_duration: "",
  story_kind: "day", story_at: 0, story_precision: "day", story_minutes: null, threads: [], payoffs: [], created_at: "", updated_at: "",
};
const render = (scenes: SceneMeta[]) => renderToStaticMarkup(
  <TimelineView scenes={scenes} chapters={[chapter]} offline onCard={() => {}} onOpen={() => {}} onOpenScenes={() => {}} />,
);
afterEach(() => vi.clearAllMocks());

describe("TimelineView", () => {
  it("shows story details, reading order, passage links, gaps and unplaced reasons", () => {
    const html = render([card, { ...card, id: "later", story_time: "Day 5", position: 1, chapter_id: null },
      { ...card, id: "unread", story_time: "Before the war" }, { ...card, id: "empty", story_time: "" },
      { ...card, id: "date", story_time: "1888-06-14" }]);
    for (const text of ["Landing", "Mara arrives.", "Ch 1", "scene 1", "Harbour", "3 days later", "Not in a chapter",
      "Unplaced", "Before the war", "No story time", "the rest of the book uses day numbers", "Show in chapter", "Offline:"]) {
      expect(html).toContain(text);
    }
    expect(html).not.toContain("Open Scenes");
    expect(render([])).toContain("Give scene cards a story time");
    expect(render([])).toContain("Open Scenes");
  });

  it("renders labelled lanes in first-appearance order", () => {
    vi.mocked(React.useState).mockReturnValueOnce([true, vi.fn()]);
    const html = render([card, { ...card, id: "none", pov: "", story_time: "Day 2" }]);
    expect(html).toContain("timeline-by-pov");
    expect(html).toContain('class="timeline-lane">Mara');
    expect(html).toContain('class="timeline-lane">No point of view');
    expect(html).toContain("grid-column:2");
  });

  it("lists a clash with links to both cards and marks each involved row", () => {
    const html = render([card, { ...card, id: "other", title: "Signal", story_time: "Day 1, evening", location: "Lighthouse" }]);
    expect(html).toContain("Mara is at the Harbour and at the Lighthouse on Day 1, evening");
    expect(html.match(/class="scene-card timeline-row timeline-clash"/g)).toHaveLength(2);
    expect(html).toContain(">Landing</button>");
    expect(html).toContain(">Signal</button>");
  });
});

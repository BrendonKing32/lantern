import { renderToStaticMarkup } from "react-dom/server";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { nameResolver } from "../../shared/sceneNames";
import { parseStoryTime } from "../../shared/storyTime";
import type { BibleEntry, ChapterMeta, SceneMeta } from "../../shared/types";
import { guideIndex } from "../../shared/wikilinks";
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

  it("says how old people are after their names, and counts scenes before someone was born", () => {
    const people = [["mara", "Mara", "1862"], ["tom", "Tom", "14 June 1889"]].map(([id, name, born]) =>
      ({ id, project_id: "p", kind: "character", name, aliases: [], body: "", born, created_at: "", updated_at: "" }) as BibleEntry);
    const resolve = nameResolver(guideIndex(people, []));
    const dated = (id: string, story_time: string, over: Partial<SceneMeta> = {}) =>
      ({ ...card, id, title: id, story_time, story_kind: "date" as const, story_at: parseStoryTime(story_time)!.at, ...over });
    const show = (scenes: SceneMeta[]) => renderToStaticMarkup(
      <TimelineView scenes={scenes} chapters={[chapter]} offline={false} onCard={() => {}} onOpen={() => {}} onOpenScenes={() => {}} resolve={resolve} />,
    );
    const html = show([dated("Before", "14 June 1888", { characters: "Mara, Tom, Wren" }), dated("After", "14 June 1920")]);
    const text = html.replace(/<[^>]+>/g, "");
    expect(text).toContain("POV: Mara (25 or 26) · Harbour");
    expect(text).toContain("Characters: Mara (25 or 26), Tom (not born yet), Wren");
    expect(html).toContain('<span class="not-born">not born yet</span>');
    expect(text).toContain("POV: Mara (57 or 58)");
    expect(text).toContain("1 scene before someone was born.");
    expect(show([dated("After", "14 June 1920")])).not.toContain("before someone was born");
    // Day numbers and dates are never compared.
    expect(show([{ ...card, characters: "Tom" }])).not.toContain("(");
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

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CaptureForm } from "./QuickCapture";
import { captureNovels, captureReducer, emptyCapture, OFFLINE_MESSAGE, type CaptureFields, type CaptureState } from "../quickCapture";
import type { ProjectSummary } from "../../shared/types";

const novel = (id: string, title: string, archived_at: string | null = null): ProjectSummary => ({
  id, title, archived_at, created_at: "2026", updated_at: "2026", chapter_count: 1, word_count: 0,
});
const shelf = [novel("p", "The Lamplighter"), novel("old", "Shelved book", "2026-01-01")];
const noop = () => {};

function render(state: CaptureState, { novels = captureNovels(shelf), offline = false } = {}) {
  return renderToStaticMarkup(
    <CaptureForm state={state} novels={novels} offline={offline} onEdit={noop} onSubmit={noop} onRetry={noop}
      onAnother={noop} onOpen={noop} onClose={noop} />,
  );
}

const typed = (patch: Partial<CaptureFields>) => captureReducer(emptyCapture(), { type: "edit", patch });

describe("quick capture form", () => {
  it("explains that a novel is needed on an empty shelf", () => {
    const html = render(emptyCapture(), { novels: captureNovels([novel("old", "Shelved book", "2026")]) });
    expect(html).toContain("Start a novel first");
    expect(html).not.toContain("<select");
  });

  it("offers only novels on the shelf, with none chosen until the writer picks one", () => {
    const html = render(emptyCapture());
    expect(html).toContain('<option value="" selected="">Choose a novel</option>');
    expect(html).toContain("The Lamplighter");
    expect(html).not.toContain("Shelved book");
    expect(html).toContain("Save note");
    expect(render(typed({ kind: "scene" }))).toContain("Save scene card");
  });

  it("shows the limits as the writer types, without cutting the text", () => {
    const long = "y".repeat(2_005);
    const html = render(typed({ projectId: "p", kind: "scene", title: "Storm", text: long }));
    expect(html).toContain(long);
    expect(html).not.toContain("maxlength");
    expect(html).toContain('class="capture-count capture-over">2,005 / 2,000 characters');
    expect(html).toContain("A scene summary can be up to 2,000 characters. Shorten the text.");
    expect(html).toMatch(/<button type="submit" class="btn btn-lamp" disabled="">Save scene card/);
  });

  it("disables saving offline and says a connection is needed", () => {
    const html = render(typed({ projectId: "p", title: "Idea" }), { offline: true });
    expect(html).toContain(OFFLINE_MESSAGE);
    expect(html).toMatch(/<button type="submit" class="btn btn-lamp" disabled="">Save note/);
  });

  it("keeps the text after a refusal and shows why", () => {
    const saving = captureReducer(typed({ projectId: "p", title: "Mara", text: "Notes on Mara" }), { type: "send", captureId: "id" });
    const html = render(captureReducer(saving, { type: "failed", failure: { saved: "no", message: "“Mara” is already used. Choose another title.", field: "title" } }));
    expect(html).toContain('value="Mara"');
    expect(html).toContain("Notes on Mara");
    expect(html).toContain("“Mara” is already used. Choose another title.");
    expect(html).not.toContain("readOnly");
  });

  it("shows Saving, then after an uncertain result locks the text and offers only Try again", () => {
    const saving = captureReducer(typed({ projectId: "p", title: "Idea", text: "Body" }), { type: "send", captureId: "id" });
    expect(render(saving)).toContain("Saving…");
    expect(render(saving)).not.toContain("Saved.");
    const html = render(captureReducer(saving, { type: "failed", failure: { saved: "unknown", message: "?" } }));
    expect(html).toContain("Try again");
    expect(html).toContain("it won&#x27;t make a second copy");
    expect(html).toContain("try again first, then start a new capture");
    expect(html).toContain('<input aria-label="Title" readOnly="" aria-describedby="capture-title-count" value="Idea"/>');
    expect(html).not.toContain("Save note");
    expect(render(captureReducer(saving, { type: "failed", failure: { saved: "unknown", message: "?" } }), { offline: true }))
      .toMatch(/<button type="button" class="btn btn-lamp" disabled="">Try again/);
  });

  it("says Saved once confirmed, with a way to the saved card and to capture another", () => {
    const saving = captureReducer(typed({ projectId: "p", kind: "scene", title: "Idea" }), { type: "send", captureId: "id" });
    const saved = captureReducer(saving, { type: "saved", result: { kind: "scene", id: "s1" } });
    const html = render(saved);
    expect(html).toContain("<strong>Saved.</strong>");
    expect(html).toContain("under Unassigned in Scenes of “The Lamplighter”");
    expect(html).toContain("Open in Scenes");
    expect(html).toContain("Capture another");
    expect(render(captureReducer(saved, { type: "checked", check: "missing" }))).toContain("has since been deleted from Scenes");
  });
});

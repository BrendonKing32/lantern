import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Letter, Snapshot } from "../../shared/types";
import { LetterList, NO_STORAGE, saveLabel } from "./LetterEditor";
import { HistoryPanel, type HistorySource } from "./HistoryPanel";
import { SubmissionTabs } from "./SubmissionsView";

const letter = (over: Partial<Letter> = {}): Letter => ({
  id: "q", project_id: "p", kind: "query", name: "Query letter", word_count: 312, version: 3, position: 0,
  created_at: "", updated_at: "", ...over,
});

describe("Query and synopsis", () => {
  it("lists letters with their kind and word count", () => {
    const html = renderToStaticMarkup(<LetterList letters={[letter(), letter({ id: "s", kind: "synopsis", name: "One-page synopsis", word_count: 1 })]} selected="q" onSelect={() => {}} />);
    expect(html).toContain("Query letter · 312 words");
    expect(html).toContain("One-page synopsis");
    expect(html).toContain("Synopsis · 1 word");
    expect(html).toContain('aria-current="true"');
  });

  it("says how saving stands, offline and when storage is blocked", () => {
    expect(saveLabel({ state: "offline" })).toBe("Not saved yet: offline");
    expect(saveLabel({ state: "readonly" })).toBe(NO_STORAGE);
    expect(NO_STORAGE).toBe("This browser won't keep unsaved writing on this device, so the letter can't be edited here.");
    expect(saveLabel({ state: "conflict", version: 2, content: "" })).toContain("another device");
    expect(saveLabel({ state: "error", detail: "Too long" })).toBe("Not saved: Too long");
  });

  it("shows the Where to submit and Query and synopsis tabs", () => {
    const html = renderToStaticMarkup(<SubmissionTabs tab="letters" onTab={() => {}} />);
    expect(html).toMatch(/aria-selected="false"[^>]*>Where to submit/);
    expect(html).toMatch(/aria-selected="true"[^>]*>Query and synopsis/);
  });
});

describe("History for letters and chapters", () => {
  it("uses the source's wording and loaders", () => {
    const source: HistorySource = {
      key: "q",
      list: async () => [] as Snapshot[],
      read: async () => { throw new Error("unused"); },
      noun: "letter",
      note: "Copies of this letter.",
    };
    const html = renderToStaticMarkup(
      <HistoryPanel source={source} title="Query letter" currentText={() => ""} canRestore onRestore={() => {}} onClose={() => {}} />,
    );
    expect(html).toContain("Copies of this letter.");
    expect(html).toContain("History of Query letter");
  });
});

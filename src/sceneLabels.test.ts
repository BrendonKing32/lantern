import { EditorState, type TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { SceneMeta } from "../shared/types";
import { countWords } from "../shared/wordcount";
import { splitScenes } from "../shared/scenes";
import {
  computeSceneLabels, createSceneLabelCache, insertSceneBreak, sceneLabels, sceneLabelsEnabled, setSceneLabelsEnabled,
  type SceneLabelSnapshot,
} from "./sceneLabels";
import { sceneParserLoader } from "./sceneParser";

vi.mock("../shared/scenes", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../shared/scenes")>();
  return { ...actual, splitScenes: vi.fn(actual.splitScenes) };
});

// The editor loads the parser on its own (src/sceneParser.ts); src/sceneParser.test.ts covers the wait.
beforeAll(() => sceneParserLoader.load());

function card(id: string, passage_index: number | null, position: number, in_text = true): SceneMeta {
  return {
    id, passage_index, position, in_text, title: `Card ${id}`, chapter_id: "chapter",
    project_id: "project", summary: "", pov: "", location: "", characters: "", status: "drafted",
    word_count: 0, excerpt: "", unconfirmed: false, unlinked_at: null, merged_into: null, story_time: "", story_duration: "", story_kind: null, story_at: null, story_precision: null, story_minutes: null, threads: [], payoffs: [],
    created_at: "", updated_at: "",
  };
}

describe("scene labels", () => {
  const baselineText = "# Chapter\n\nFirst passage.\n\n***\n\nSecond passage.\n\n---\n\nThird passage.";
  const snapshot: SceneLabelSnapshot = {
    chapterId: "chapter", baselineVersion: 4, baselineText, chapterTitle: "Chapter",
    cards: [card("first", 0, 0), card("third", 2, 1), card("planned", null, 2, false)],
  };
  /** Labels without a cache, checked against a cold and a warm cache. */
  const labels = (text: string, snap: SceneLabelSnapshot) => {
    const uncached = computeSceneLabels(text, snap);
    const cache = createSceneLabelCache();
    expect(computeSceneLabels(text, snap, cache)).toEqual(uncached);
    expect(computeSceneLabels(text, snap, cache)).toEqual(uncached);
    return uncached;
  };

  it("uses baseline passage indexes and leaves uncarded passages as placeholders", () => {
    const result = labels(baselineText, snapshot);
    expect(result.map(({ text }) => text)).toEqual(["Card first", "Scene 2 · no card", "Card third"]);
    expect(result.map(({ from }) => from)).toEqual([0, baselineText.indexOf("\n\nSecond") + 1, baselineText.indexOf("\n\nThird") + 1]);
    expect(result.map(({ card }) => card?.id ?? null)).toEqual(["first", null, "third"]);
  });

  it("matches the saved anchors after a new break rather than shifting cards", () => {
    const current = baselineText.replace("First passage.", "New passage.\n\n***\n\nFirst passage.");
    expect(labels(current, snapshot).map((label) => label.text))
      .toEqual(["Scene 1 · no card", "Card first", "Scene 3 · no card", "Card third"]);
  });

  it("uses a refreshed listing against its saved baseline, not the current edit", () => {
    const changed = baselineText.replace("First passage.", "New passage.\n\n***\n\nFirst passage.");
    const refreshed = { ...snapshot, cards: [card("first", 0, 0), card("new", 1, 1), card("third", 2, 2)] };
    expect(labels(changed, refreshed).map((label) => label.text))
      .toEqual(["Scene 1 · no card", "Card first", "Card new", "Card third"]);
  });

  it("does not invent anchors for invalid or duplicate passage indexes", () => {
    const cards = [card("a", 0, 0), card("b", 0, 1), card("c", 99, 2), card("d", null, 3)];
    expect(labels(baselineText, { ...snapshot, cards }).every((label) => !label.card)).toBe(true);
  });

  it("keeps the document and its word count unchanged with widgets installed", () => {
    const state = EditorState.create({
      doc: baselineText,
      extensions: sceneLabels({ snapshot: () => snapshot, open: () => {} }),
    });
    expect(state.doc.toString()).toBe(baselineText);
    expect(state.doc.length).toBe(baselineText.length);
    expect(countWords(state.doc.toString())).toBe(countWords(baselineText));
    const edited = state.update({ changes: { from: 0, insert: "Hello " } }).state;
    expect(edited.doc.toString()).toBe(`Hello ${baselineText}`);
  });
});

describe("baseline cache", () => {
  const baselineText = "# Chapter\n\nFirst passage.\n\n***\n\nSecond passage.\n\n---\n\nThird passage.";
  const edited = baselineText.replace("Second passage.", "Second passage, revised.");
  const base: SceneLabelSnapshot = {
    chapterId: "chapter", baselineVersion: 4, baselineText, chapterTitle: "Chapter",
    cards: [card("first", 0, 0), card("third", 2, 1)],
  };
  // The host builds a new snapshot object, with new card objects, on every call.
  const fresh = (over: Partial<SceneLabelSnapshot> = {}): SceneLabelSnapshot =>
    ({ ...base, cards: base.cards.map((c) => ({ ...c })), ...over });
  // Count calls made since this test began (clearing the mock would drop its implementation).
  let seen = 0;
  const callsSince = () => vi.mocked(splitScenes).mock.calls.slice(seen);
  const baselineSplits = () => callsSince().filter(([text]) => text === baselineText).length;

  beforeEach(() => { seen = vi.mocked(splitScenes).mock.calls.length; });

  it("splits the baseline once over repeated refreshes of the same snapshot", () => {
    const cache = createSceneLabelCache();
    for (let i = 0; i < 5; i++) computeSceneLabels(edited, fresh(), cache);
    expect(baselineSplits()).toBe(1);
    // The edited text is the real document and is split every time.
    expect(callsSince().filter(([text]) => text === edited)).toHaveLength(5);
  });

  it("splits again for a new baseline version, title or chapter", () => {
    const cache = createSceneLabelCache();
    computeSceneLabels(edited, fresh(), cache);
    computeSceneLabels(edited, fresh({ baselineVersion: 5 }), cache);
    computeSceneLabels(edited, fresh({ baselineVersion: 5, chapterTitle: "Renamed" }), cache);
    computeSceneLabels(edited, fresh({ baselineVersion: 5, chapterTitle: "Renamed", chapterId: "other" }), cache);
    expect(baselineSplits()).toBe(4);
  });

  it("matches again when a card's position or passage index changes, but not for a new title", () => {
    const cache = createSceneLabelCache();
    const doc = `${baselineText}\n`;
    computeSceneLabels(doc, fresh(), cache);
    const moved = computeSceneLabels(doc, fresh({ cards: [card("first", 1, 0), card("third", 2, 1)] }), cache);
    expect(moved.map((label) => label.card?.id ?? null)).toEqual([null, "first", "third"]);
    computeSceneLabels(doc, fresh({ cards: [card("first", 1, 3), card("third", 2, 1)] }), cache);
    expect(baselineSplits()).toBe(3);
    // A renamed card reuses the match but shows its new title.
    const renamed = { ...card("first", 1, 3), title: "The storm" };
    const result = computeSceneLabels(doc, fresh({ cards: [renamed, card("third", 2, 1)] }), cache);
    expect(baselineSplits()).toBe(3);
    expect(result[1]).toMatchObject({ text: "The storm", card: renamed });
  });

  it("holds one entry, replaced when the chapter changes", () => {
    const cache = createSceneLabelCache();
    computeSceneLabels(edited, fresh(), cache);
    const first = cache.entry;
    computeSceneLabels(edited, fresh({ chapterId: "other" }), cache);
    expect(cache.entry).not.toBe(first);
    expect(cache.entry?.key).toContain("other");
    expect(Object.keys(cache.entry!)).toEqual(["key", "baseline", "matchCards"]);
    // Going back splits again: only the latest chapter is kept.
    computeSceneLabels(edited, fresh(), cache);
    expect(baselineSplits()).toBe(3);
  });
});

describe("insertSceneBreak", () => {
  function run(doc: string, from: number, to = from) {
    let state = EditorState.create({ doc, selection: { anchor: from, head: to } });
    const view = {
      get state() { return state; },
      dispatch: (...specs: TransactionSpec[]) => { state = state.update(...specs).state; },
    } as unknown as EditorView;
    expect(insertSceneBreak(view)).toBe(true);
    return state;
  }

  it("inserts the chapter's most common break at the cursor", () => {
    const text = "One\n\n---\n\nTwo\n\n***\n\nThree\n\n---\n\nFour";
    expect(run(text, 3).doc.toString()).toBe(text.slice(0, 3) + "\n\n---\n\n" + text.slice(3));
  });

  describe("scene label preference", () => {
    afterEach(() => vi.unstubAllGlobals());

    it("defaults on and remembers the choice", () => {
      const data = new Map<string, string>();
      vi.stubGlobal("localStorage", {
        getItem: (key: string) => data.get(key) ?? null,
        setItem: (key: string, value: string) => data.set(key, value),
      });
      expect(sceneLabelsEnabled()).toBe(true);
      setSceneLabelsEnabled(false);
      expect(sceneLabelsEnabled()).toBe(false);
      setSceneLabelsEnabled(true);
      expect(sceneLabelsEnabled()).toBe(true);
    });

    it("defaults on when storage is unavailable", () => {
      vi.stubGlobal("localStorage", {
        getItem: () => { throw new Error("blocked"); },
        setItem: () => { throw new Error("blocked"); },
      });
      expect(sceneLabelsEnabled()).toBe(true);
      expect(() => setSceneLabelsEnabled(false)).not.toThrow();
    });
  });

  it("uses the first style on a tie, or *** when there are no breaks", () => {
    const text = "One\n\n#\n\nTwo\n\n***\n\nThree";
    expect(run(text, 0).doc.toString()).toBe("\n\n#\n\n" + text);
    expect(run("One", 0, 3).doc.toString()).toBe("\n\n***\n\n");
  });

  it("replaces the selection and puts the caret after the inserted break", () => {
    const state = run("before chosen after", 7, 13);
    expect(state.doc.toString()).toBe("before \n\n***\n\n after");
    expect(state.selection.main.empty).toBe(true);
    expect(state.selection.main.head).toBe(14);
  });

  it("does not dispatch in a read-only editor", () => {
    const state = EditorState.create({ doc: "Unchanged", extensions: EditorState.readOnly.of(true) });
    const dispatch = vi.fn();
    expect(insertSceneBreak({ state, dispatch } as unknown as EditorView)).toBe(false);
    expect(dispatch).not.toHaveBeenCalled();
    expect(state.doc.toString()).toBe("Unchanged");
  });
});

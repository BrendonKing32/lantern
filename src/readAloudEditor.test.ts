import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { Follower, HAND_SCROLL_HOLD, readAloudShown, readingField, readingRange } from "./readAloudEditor";

function decorated(state: EditorState): [number, number][] {
  const out: [number, number][] = [];
  for (const source of state.facet(EditorView.decorations)) {
    const set = typeof source === "function" ? null : source;
    set?.between(0, state.doc.length, (from, to, value) => {
      if (value.spec.class === "cm-reading") out.push([from, to]);
    });
  }
  return out;
}

describe("reading highlight", () => {
  it("marks the sentence being read and clears it", () => {
    let state = EditorState.create({ doc: "One. Two.", extensions: readingField });
    state = state.update({ effects: readAloudShown.of({ from: 5, to: 9 }) }).state;
    expect(readingRange(state)).toEqual({ from: 5, to: 9 });
    expect(decorated(state)).toEqual([[5, 9]]);
    state = state.update({ effects: readAloudShown.of(null) }).state;
    expect(readingRange(state)).toBeNull();
    expect(decorated(state)).toEqual([]);
  });

  it("moves with edits, never changing the text itself", () => {
    let state = EditorState.create({ doc: "One. Two.", extensions: readingField });
    state = state.update({ effects: readAloudShown.of({ from: 5, to: 9 }) }).state;
    expect(state.doc.toString()).toBe("One. Two.");
    state = state.update({ changes: { from: 0, insert: "Zero. " } }).state;
    expect(readingRange(state)).toEqual({ from: 11, to: 15 });
    state = state.update({ changes: { from: 11, to: 15 } }).state;
    expect(readingRange(state)).toBeNull();
  });

  it("is absent from editors without it", () => {
    expect(readingRange(EditorState.create({ doc: "x" }))).toBeNull();
  });
});

describe("following the page", () => {
  it("pauses following for a while after the writer scrolls by hand", () => {
    let now = 0;
    const follower = new Follower(() => now);
    expect(follower.following()).toBe(true);
    (follower as unknown as { handAt: number }).handAt = 0;
    now = HAND_SCROLL_HOLD - 1;
    expect(follower.following()).toBe(false);
    now = HAND_SCROLL_HOLD;
    expect(follower.following()).toBe(true);
    (follower as unknown as { handAt: number }).handAt = now;
    follower.resume();
    expect(follower.following()).toBe(true);
  });
});

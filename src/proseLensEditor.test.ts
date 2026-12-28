import { describe, expect, it } from "vitest";
import { Compartment, EditorState } from "@codemirror/state";
import { lensExtensions, lensField, lookAgain, showFinding, stepFinding, stopAt, type LensConfig } from "./proseLensEditor";
import { dialogue } from "./proseLens/dialogue";
import { filterWords } from "./proseLens/filterWords";
import { DEFAULT_LENS_OPTIONS } from "./proseLensSettings";
import { lensPlace } from "./components/useProseLens";

const TEXT = "She saw it, felt it and “heard” it.";
const config: LensConfig = { lens: filterWords, names: new Set(), ignored: new Set(), options: DEFAULT_LENS_OPTIONS };
const slot = new Compartment();
const begin = () => EditorState.create({ doc: TEXT, extensions: slot.of(lensExtensions(config)) });
const words = (s: EditorState) => s.field(lensField).findings.map((f) => s.sliceDoc(f.from, f.to));
const current = (s: EditorState) => {
  const f = s.field(lensField).current;
  return f && s.sliceDoc(f.from, f.to);
};
const show = (s: EditorState, i: number) => s.update({ effects: showFinding.of(s.field(lensField).findings[i]) }).state;
const again = (s: EditorState) => s.update({ effects: lookAgain.of(null) }).state;

describe("a lens in the editor", () => {
  it("looks at once, and again when an option changes, keeping the current mark", () => {
    let state = show(begin(), 1);
    expect(words(state)).toEqual(["saw", "felt"]);
    const all = { ...config, options: { ...DEFAULT_LENS_OPTIONS, skipDialogue: false } };
    state = state.update({ effects: slot.reconfigure(lensExtensions(all)) }).state;
    expect(words(state)).toEqual(["saw", "felt", "heard"]);
    expect(current(state)).toBe("felt");
    state = state.update({ effects: slot.reconfigure(lensExtensions(null)) }).state;
    expect(state.field(lensField, false)).toBeUndefined();
  });

  it("moves marks with the text and drops a deleted one, before it looks again", () => {
    let state = show(begin(), 1);
    state = state.update({ changes: { from: 0, insert: "They felt it. " } }).state;
    expect(words(state)).toEqual(["saw", "felt"]); // the new word waits for the next look
    expect(current(state)).toBe("felt");
    state = state.update({ changes: { from: 18, to: 21 } }).state;
    expect(words(state)).toEqual(["felt"]);
    state = again(state);
    expect(words(state)).toEqual(["felt", "felt"]);
    expect(state.field(lensField).current).toBe(state.field(lensField).findings[1]);
  });

  it("lets go of the current mark when its word is no longer found", () => {
    let state = show(begin(), 0);
    state = state.update({ changes: { from: 5, to: 6, insert: "e" } }).state; // saw → sew
    expect(current(again(state))).toBeNull();
  });
});

describe("the lens bar", () => {
  const at = (from: number, to = from) => ({ from, to });
  const step = (s: EditorState, sel: { from: number; to: number }, by: 1 | -1) => {
    const f = stepFinding(s.field(lensField), sel, by);
    return f && s.sliceDoc(f.from, f.to);
  };

  it("goes by the caret, and wraps", () => {
    const state = begin();
    expect([step(state, at(0), 1), step(state, at(9), 1), step(state, at(30), 1)]).toEqual(["saw", "felt", "saw"]);
    expect([step(state, at(30), -1), step(state, at(9), -1), step(state, at(0), -1)]).toEqual(["felt", "saw", "felt"]);
  });

  it("doesn't stay on the current mark when the caret is at its start", () => {
    expect(step(show(begin(), 0), at(4), 1)).toBe("felt");
  });

  it("passes over marks that only tint, and never makes one current", () => {
    const doc = "“No,” she said. “No,” he muttered. “No,” she said.";
    const state = EditorState.create({ doc, extensions: slot.of(lensExtensions({ ...config, lens: dialogue })) });
    const { findings } = state.field(lensField);
    expect(findings.map((f) => f.mark)).toEqual(["quiet", "word", "quiet"]);
    expect(lensPlace(state.field(lensField)).count).toBe(1);
    for (const by of [1, -1] as const) for (const pos of [0, 12, 28, doc.length]) expect(step(state, at(pos), by)).toBe("muttered");
    expect(stopAt(findings, findings[0].from + 1)).toBeNull();
    expect(stopAt(findings, findings[1].from + 1)).toBe(findings[1]);
  });

  it("counts, says which is current, and has nowhere to go with none", () => {
    expect(lensPlace(begin().field(lensField))).toEqual({ count: 2, current: null, note: "" });
    expect(lensPlace(show(begin(), 1).field(lensField))).toEqual({ count: 2, current: 1, note: "“felt”" });
    const clean = EditorState.create({ doc: "The lamp was lit.", extensions: lensExtensions(config) });
    expect(lensPlace(clean.field(lensField)).count).toBe(0);
    expect(step(clean, at(0), 1)).toBeNull();
  });
});

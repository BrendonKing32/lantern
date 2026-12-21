import { describe, expect, it } from "vitest";
import { linter, setDiagnostics, type Diagnostic } from "@codemirror/lint";
import { EditorState } from "@codemirror/state";
import { checkerStarted, checkerStatus, currentIndex, currentProblem, problemsIn, showProblem, stepProblem } from "./grammarBar";

const TEXT = "She recieved a lettr from teh inn.";
const found = (text: string, word: string): Diagnostic => {
  const from = text.indexOf(word);
  return { from, to: from + word.length, severity: "warning", message: `Is ${word} right?` };
};
const check = (state: EditorState, ...words: string[]) =>
  state.update(setDiagnostics(state, words.map((w) => found(state.doc.toString(), w)))).state;
const begin = () => check(EditorState.create({ doc: TEXT, extensions: [linter(null), currentProblem, checkerStatus] }), "recieved", "lettr", "teh");
const open = (state: EditorState, i: number) => {
  const p = problemsIn(state)[i];
  return state.update({ effects: showProblem.of({ from: p.from, to: p.to, message: p.diagnostic.message }) }).state;
};
const word = (state: EditorState) => {
  const p = state.field(currentProblem);
  return p && state.sliceDoc(p.from, p.to);
};

describe("the current grammar problem", () => {
  it("follows edits before it and stays through a new check", () => {
    let state = open(begin(), 1);
    state = state.update({ changes: { from: 0, insert: "Then: " } }).state;
    expect(word(state)).toBe("lettr");
    state = check(state, "recieved", "lettr", "teh");
    expect(word(state)).toBe("lettr");
    expect(currentIndex(problemsIn(state), state.field(currentProblem))).toBe(1);
  });

  it("doesn't take in text typed against its end", () => {
    let state = open(begin(), 1);
    state = state.update({ changes: { from: state.field(currentProblem)!.to, insert: " today" } }).state;
    expect(word(state)).toBe("lettr");
  });

  it("goes when a check no longer finds it, or its text is deleted", () => {
    const state = open(begin(), 1);
    expect(word(check(state, "recieved", "teh"))).toBeNull();
    const { from, to } = state.field(currentProblem)!;
    expect(word(state.update({ changes: { from, to } }).state)).toBeNull();
  });
});

describe("stepProblem", () => {
  const all = problemsIn(begin());
  const at = (current: number, caret: number, by: 1 | -1) => all.indexOf(stepProblem(all, current, caret, by)!);

  it("steps from the current problem and wraps", () => {
    expect([at(0, 0, 1), at(2, 0, 1), at(1, 0, -1), at(0, 0, -1)]).toEqual([1, 0, 0, 2]);
  });

  it("steps from the caret when none is current, and wraps", () => {
    expect([at(-1, 0, 1), at(-1, 14, 1), at(-1, 34, 1), at(-1, 14, -1), at(-1, 0, -1)]).toEqual([0, 1, 0, 0, 2]);
  });

  it("has nowhere to go with no problems", () => {
    expect(stepProblem([], -1, 0, 1)).toBeNull();
  });
});

describe("checkerStatus", () => {
  it("tells a clean chapter from a checker that didn't start", () => {
    let state = EditorState.create({ doc: TEXT, extensions: [linter(null), currentProblem, checkerStatus] });
    expect(state.field(checkerStatus)).toBe("checking");
    state = check(state.update({ effects: checkerStarted.of(false) }).state);
    expect(state.field(checkerStatus)).toBe("failed");
    state = state.update({ effects: checkerStarted.of(true) }).state;
    expect(state.field(checkerStatus)).toBe("checking");
    expect(check(state).field(checkerStatus)).toBe("ready");
  });
});

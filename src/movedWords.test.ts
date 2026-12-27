import { describe, expect, it } from "vitest";
import { history, redo, undo } from "@codemirror/commands";
import { EditorState, type Transaction, type TransactionSpec } from "@codemirror/state";
import { countWords } from "../shared/wordcount";
import { movedWords, movedWordsHistory, wordsChanged } from "./movedWords";

/** A chapter with undo history, keeping what each edit counted. */
function chapter(doc: string) {
  let state = EditorState.create({ doc, extensions: [history(), movedWordsHistory] });
  const counted: { revised: number; moved: number }[] = [];
  const apply = (tr: Transaction) => {
    counted.push(wordsChanged({ changes: tr.changes, startState: tr.startState, transactions: [tr] }));
    state = tr.state;
  };
  return {
    counted,
    text: () => state.doc.toString(),
    edit: (spec: TransactionSpec) => apply(state.update(spec)),
    undo: () => undo({ state, dispatch: apply }),
    redo: () => redo({ state, dispatch: apply }),
  };
}
const TEXT = "One two three. Four five.";
const setAside = { changes: { from: 0, to: 15 }, effects: movedWords.of(-3) };

describe("moved words", () => {
  it("counts a move apart from writing, and reverses it on every undo and redo", () => {
    const c = chapter(TEXT);
    c.edit(setAside);
    c.undo();
    expect(c.text()).toBe(TEXT);
    c.redo();
    expect(c.text()).toBe("Four five.");
    c.undo();
    expect(c.counted).toEqual([-3, 3, -3, 3].map((moved) => ({ revised: 0, moved })));
  });

  it("reverses words put in", () => {
    const c = chapter("Four five.");
    c.edit({ changes: { from: 0, insert: "One two three. " }, effects: movedWords.of(3) });
    c.undo();
    c.redo();
    expect(c.counted.map((n) => n.moved)).toEqual([3, -3, 3]);
  });

  it("counts ordinary edits, and their undo, as revision only", () => {
    const c = chapter(TEXT);
    c.edit({ changes: { from: TEXT.length, insert: " Six." } });
    c.undo();
    expect(c.counted).toEqual([{ revised: 1, moved: 0 }, { revised: 1, moved: 0 }]);
  });

  it("reverses only the moved part when Undo takes back typing joined to the move", () => {
    const c = chapter(TEXT);
    c.edit(setAside);
    c.edit({ changes: { from: 0, insert: "Zero " }, userEvent: "input.type" });
    const before = countWords(c.text());
    c.undo();
    expect(c.text()).toBe(TEXT);
    expect(c.counted.at(-1)!.moved).toBe(3);
    expect(countWords(TEXT) - before - c.counted.at(-1)!.moved).toBe(-1); // the typed word, taken back
  });

  it("separates a move from typing that reaches the page in the same update", () => {
    const start = EditorState.create({ doc: TEXT, extensions: [history(), movedWordsHistory] });
    const move = start.update(setAside);
    const typed = move.state.update({ changes: { from: 0, insert: "Zero " } });
    expect(wordsChanged({ changes: move.changes.compose(typed.changes), startState: start, transactions: [move, typed] }))
      .toEqual({ revised: 1, moved: -3 });
  });
});

import { EditorState, type ChangeSpec } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { countWords } from "../shared/wordcount";
import { EditorWordCount } from "./editorWordCount";

function edit(state: EditorState, counter: EditorWordCount, changes: ChangeSpec): EditorState {
  const transaction = state.update({ changes });
  counter.update(transaction.changes, transaction.state.doc);
  expect(counter.count()).toBe(countWords(transaction.state.doc.toString()));
  return transaction.state;
}

describe("editor word counts", () => {
  it("counts edits at word and line boundaries, including multiple changes", () => {
    let state = EditorState.create({ doc: "# Café naïve\nDon't stop—it's a long-term story.\n終わり １２３" });
    const counter = new EditorWordCount(state.doc);
    expect(counter.count()).toBe(countWords(state.doc.toString()));
    state = edit(state, counter, { from: 6, insert: "-new" });
    state = edit(state, counter, { from: 0, to: 2, insert: "First\n" });
    state = edit(state, counter, [
      { from: 2, to: 4, insert: "’" },
      { from: state.doc.length - 3, insert: "\nnew words" },
    ]);
    state = edit(state, counter, { from: 0, to: state.doc.length, insert: "" });
    edit(state, counter, { from: 0, insert: "one\n\ntwo" });
  });

  it("falls back for Markdown constructs that can span lines and recovers after removal", () => {
    let state = EditorState.create({ doc: "before\nmiddle\nafter" });
    const counter = new EditorWordCount(state.doc);
    counter.count();
    state = edit(state, counter, { from: 7, insert: "```js\n" });
    state = edit(state, counter, { from: state.doc.length, insert: "\n```" });
    state = edit(state, counter, { from: 0, insert: "[link\ntext](destination)\n![alt](image)\n" });
    state = edit(state, counter, { from: 1, to: 4, insert: "other" });
    state = edit(state, counter, { from: 0, to: state.doc.length, insert: "under<u>lined</u> word" });
    state = edit(state, counter, { from: 5, to: 8 });
    state = edit(state, counter, { from: 0, to: state.doc.length, insert: "plain\ntext" });
    edit(state, counter, { from: 5, insert: " more" });
  });

  it("handles edits before the first count and between delayed counts", () => {
    let state = EditorState.create({ doc: "old\ntext" });
    const counter = new EditorWordCount(state.doc);
    let tx = state.update({ changes: { from: 0, to: 3, insert: "new words" } });
    counter.update(tx.changes, tx.state.doc);
    state = tx.state;
    tx = state.update({ changes: { from: 0, insert: "[link](url) " } });
    counter.update(tx.changes, tx.state.doc);
    state = tx.state;
    expect(counter.count()).toBe(countWords(state.doc.toString()));
    tx = state.update({ changes: { from: 0, to: 11 } });
    counter.update(tx.changes, tx.state.doc);
    state = tx.state;
    tx = state.update({ changes: { from: state.doc.length, insert: " last" } });
    counter.update(tx.changes, tx.state.doc);
    expect(counter.count()).toBe(countWords(tx.state.doc.toString()));
  });

  it("matches full counts over varied edit sequences", () => {
    let seed = 123456;
    const random = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % n;
    };
    const inserts = ["word", " ", "\n", "'", "—", "é", "漢", "😀", "#", "_", "<u>", "</u>", "[x](y)", "```", "!", ""];
    for (let run = 0; run < 10; run++) {
      let state = EditorState.create({ doc: "one two\nthree four\nfive" });
      const counter = new EditorWordCount(state.doc);
      counter.count();
      for (let i = 0; i < 250; i++) {
        const from = random(state.doc.length + 1);
        const to = from + random(state.doc.length - from + 1);
        state = edit(state, counter, { from, to, insert: inserts[random(inserts.length)] });
      }
    }
  });
});

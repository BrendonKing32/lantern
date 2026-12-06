import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState, type TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { toggleFormat } from "./formatting";

function editor(doc: string, anchor = 0, head = doc.length, readOnly = false) {
  let state = EditorState.create({
    doc, selection: { anchor, head },
    extensions: [markdown({ base: markdownLanguage }), EditorState.readOnly.of(readOnly), EditorState.allowMultipleSelections.of(true)],
  });
  return {
    get state() { return state; },
    dispatch: (...specs: TransactionSpec[]) => { state = state.update(...specs).state; },
  } as unknown as EditorView;
}

describe("formatting shortcuts", () => {
  it.each([
    ["bold", "**night**"],
    ["italic", "*night*"],
    ["underline", "<u>night</u>"],
    ["strike", "~~night~~"],
  ] as const)("toggles %s while keeping the words selected", (format, text) => {
    const view = editor("night");
    expect(toggleFormat(format)(view)).toBe(true);
    expect(view.state.doc.toString()).toBe(text);
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe("night");
    toggleFormat(format)(view);
    expect(view.state.doc.toString()).toBe("night");
  });

  it.each(["bold", "italic", "underline", "strike"] as const)("removes %s when its marks are selected too", (format) => {
    const view = editor("night");
    toggleFormat(format)(view);
    view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } });
    toggleFormat(format)(view);
    expect(view.state.doc.toString()).toBe("night");
  });

  it("combines bold and italic without mistaking bold marks for italic", () => {
    const view = editor("night");
    toggleFormat("bold")(view);
    toggleFormat("italic")(view);
    expect(view.state.doc.toString()).toBe("***night***");
    toggleFormat("italic")(view);
    expect(view.state.doc.toString()).toBe("**night**");
    toggleFormat("bold")(view);
    expect(view.state.doc.toString()).toBe("night");
  });

  it("removes underline without removing nested styles", () => {
    const view = editor("night");
    toggleFormat("underline")(view);
    toggleFormat("strike")(view);
    toggleFormat("underline")(view);
    expect(view.state.doc.toString()).toBe("~~night~~");
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe("night");
  });

  it("removes underscore emphasis and preserves a backward selection", () => {
    const view = editor("a _quiet night_.", 14, 3);
    toggleFormat("italic")(view);
    expect(view.state.doc.toString()).toBe("a quiet night.");
    expect(view.state.selection.main.anchor).toBeGreaterThan(view.state.selection.main.head);
  });

  it("keeps whitespace and surrounding text unchanged", () => {
    const view = editor("Before  quiet night \n after.", 7, 21);
    toggleFormat("bold")(view);
    expect(view.state.doc.toString()).toBe("Before  **quiet night** \n after.");
  });

  it("inserts marks at an empty cursor and leaves it inside them", () => {
    const view = editor("night", 0, 0);
    toggleFormat("underline")(view);
    expect(view.state.doc.toString()).toBe("<u></u>night");
    expect(view.state.selection.main.head).toBe(3);
    expect(view.state.selection.main.empty).toBe(true);
  });

  it("does not change whitespace-only selections or read-only text", () => {
    const whitespace = editor(" \n ");
    toggleFormat("bold")(whitespace);
    expect(whitespace.state.doc.toString()).toBe(" \n ");
    const locked = editor("night", 0, 5, true);
    expect(toggleFormat("bold")(locked)).toBe(false);
    expect(locked.state.doc.toString()).toBe("night");
  });

  it("maps multiple selections through one edit", () => {
    const view = editor("one two");
    view.dispatch({
      selection: EditorSelection.create([EditorSelection.range(0, 3), EditorSelection.range(4, 7)]),
    });
    toggleFormat("bold")(view);
    expect(view.state.doc.toString()).toBe("**one** **two**");
    expect(view.state.selection.ranges.map((r) => view.state.sliceDoc(r.from, r.to))).toEqual(["one", "two"]);
  });

  it.each(["bold", "italic", "underline", "strike"] as const)("toggles %s across paragraphs without changing whitespace", (format) => {
    const view = editor("one\n\n two \n\nthree");
    const marker = { bold: ["**", "**"], italic: ["*", "*"], underline: ["<u>", "</u>"], strike: ["~~", "~~"] }[format];
    toggleFormat(format)(view);
    expect(view.state.doc.toString()).toBe(`${marker[0]}one${marker[1]}\n\n ${marker[0]}two${marker[1]} \n\n${marker[0]}three${marker[1]}`);
    toggleFormat(format)(view);
    expect(view.state.doc.toString()).toBe("one\n\n two \n\nthree");
  });

  it("leaves empty paragraphs and leading and trailing blank lines alone", () => {
    const view = editor("\n\none\n\n\n\ntwo\n\n");
    toggleFormat("bold")(view);
    expect(view.state.doc.toString()).toBe("\n\n**one**\n\n\n\n**two**\n\n");
    toggleFormat("bold")(view);
    expect(view.state.doc.toString()).toBe("\n\none\n\n\n\ntwo\n\n");
  });
});

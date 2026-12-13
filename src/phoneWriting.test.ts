import { Compartment, EditorSelection, EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { proseBehaviour, prosePresentation } from "./editorSetup";
import { keyboardInset, plainTextPresentation } from "./phoneWriting";

describe("keyboardInset", () => {
  it("is nothing without a visual viewport or with the whole window visible", () => {
    expect(keyboardInset({ innerHeight: 844 })).toBe(0);
    expect(keyboardInset({ innerHeight: 844, visualViewport: { height: 844, offsetTop: 0 } })).toBe(0);
    expect(keyboardInset({ innerHeight: 844, visualViewport: { height: 843.4, offsetTop: 0 } })).toBe(0);
  });

  it("measures the covered part when only the visual viewport shrinks, scrolled or not", () => {
    expect(keyboardInset({ innerHeight: 844, visualViewport: { height: 508, offsetTop: 0 } })).toBe(336);
    // iOS scrolls the visual viewport down to the caret: less of the bottom is covered.
    expect(keyboardInset({ innerHeight: 844, visualViewport: { height: 508, offsetTop: 120 } })).toBe(216);
  });

  it("is nothing when the browser resizes the window for the keyboard", () => {
    expect(keyboardInset({ innerHeight: 508, visualViewport: { height: 508, offsetTop: 0 } })).toBe(0);
  });
});

describe("switching to plain text", () => {
  const text = "# One\n\nShe said *quietly*, [[Mara|the girl]] — «ça va?»\n\n***\n\nNext **scene**.";

  it("keeps the document and selection exactly (undo is checked in e2e/phone.spec.ts)", () => {
    const slot = new Compartment();
    let state = EditorState.create({
      doc: text,
      selection: EditorSelection.range(10, 20),
      extensions: [...proseBehaviour, slot.of(prosePresentation)],
    });
    state = state.update({ changes: { from: state.doc.length, insert: "\nPasted line one\nand two" }, userEvent: "input.paste" }).state;
    const typed = state.doc.toString();
    const selection = state.selection;

    state = state.update({ effects: slot.reconfigure(plainTextPresentation) }).state;
    expect(state.doc.toString()).toBe(typed);
    expect(state.selection.eq(selection)).toBe(true);

    state = state.update({ effects: slot.reconfigure(prosePresentation) }).state;
    expect(state.doc.toString()).toBe(typed);
    expect(state.selection.eq(selection)).toBe(true);
  });
});

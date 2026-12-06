import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState, type TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { insertMarkdownLink, toggleFormat, toggleLines } from "./formatting";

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

  it("adds and removes a heading on selected lines, and changes its level", () => {
    const view = editor("One\nTwo");
    toggleLines("heading2")(view);
    expect(view.state.doc.toString()).toBe("## One\n## Two");
    toggleLines("heading1")(view);
    expect(view.state.doc.toString()).toBe("# One\n# Two");
    toggleLines("heading1")(view);
    expect(view.state.doc.toString()).toBe("One\nTwo");
  });

  it.each(["heading1", "heading2", "bullets", "numbered", "quote"] as const)(
    "leaves blank lines unchanged when applying and removing %s across a selection",
    (style) => {
      const view = editor("\nOne\n\n \t\nTwo\n\n");
      toggleLines(style)(view);
      const markers = { heading1: "# ", heading2: "## ", bullets: "- ", numbered: "1. ", quote: "> " };
      const second = style === "numbered" ? "2. " : markers[style];
      expect(view.state.doc.toString()).toBe(`\n${markers[style]}One\n\n \t\n${second}Two\n\n`);
      toggleLines(style)(view);
      expect(view.state.doc.toString()).toBe("\nOne\n\n \t\nTwo\n\n");
    },
  );

  it.each([
    ["heading1", "# "],
    ["heading2", "## "],
    ["bullets", "- "],
    ["numbered", "1. "],
    ["quote", "> "],
  ] as const)("inserts %s on a blank caret line", (style, marker) => {
    const view = editor("One\n\nTwo", 4, 4);
    toggleLines(style)(view);
    expect(view.state.doc.toString()).toBe(`One\n${marker}\nTwo`);
    expect(view.state.selection.main.head).toBe(4 + marker.length);
    toggleLines(style)(view);
    expect(view.state.doc.toString()).toBe("One\n\nTwo");
  });

  it("keeps whitespace-only selections but allows a caret on a whitespace-only line", () => {
    const selected = editor(" \t");
    toggleLines("heading1")(selected);
    expect(selected.state.doc.toString()).toBe(" \t");
    const caret = editor(" \t", 2, 2);
    toggleLines("bullets")(caret);
    expect(caret.state.doc.toString()).toBe("-  \t");
    expect(caret.state.selection.main.head).toBe(4);
  });

  it("toggles and converts list markers without changing blank lines", () => {
    const view = editor("One\nTwo\n\nThree");
    toggleLines("bullets")(view);
    expect(view.state.doc.toString()).toBe("- One\n- Two\n\n- Three");
    toggleLines("numbered")(view);
    expect(view.state.doc.toString()).toBe("1. One\n2. Two\n\n3. Three");
    toggleLines("numbered")(view);
    expect(view.state.doc.toString()).toBe("One\nTwo\n\nThree");
  });

  it("toggles quote prefixes on selected paragraphs", () => {
    const view = editor("One\nTwo");
    toggleLines("quote")(view);
    expect(view.state.doc.toString()).toBe("> One\n> Two");
    toggleLines("quote")(view);
    expect(view.state.doc.toString()).toBe("One\nTwo");
  });

  it("wraps a link and selects its URL, including with an empty selection", () => {
    const selected = editor("Lantern");
    insertMarkdownLink(selected);
    expect(selected.state.doc.toString()).toBe("[Lantern](url)");
    expect(selected.state.sliceDoc(selected.state.selection.main.from, selected.state.selection.main.to)).toBe("url");

    const empty = editor("", 0, 0);
    insertMarkdownLink(empty);
    expect(empty.state.doc.toString()).toBe("[](url)");
    expect(empty.state.sliceDoc(empty.state.selection.main.from, empty.state.selection.main.to)).toBe("url");
  });

  it("toggles inline code without disturbing surrounding Markdown", () => {
    const view = editor("**quiet**");
    view.dispatch({ selection: { anchor: 2, head: 7 } });
    toggleFormat("code")(view);
    expect(view.state.doc.toString()).toBe("**`quiet`**");
    toggleFormat("code")(view);
    expect(view.state.doc.toString()).toBe("**quiet**");
  });

  it.each([
    [2, 7],
    [0, 9],
    [7, 2],
    [9, 0],
  ])("removes complete double-backtick delimiters for selection %i to %i", (anchor, head) => {
    const view = editor("``quiet``", anchor, head);
    toggleFormat("code")(view);
    expect(view.state.doc.toString()).toBe("quiet");
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe("quiet");
    expect(view.state.selection.main.anchor > view.state.selection.main.head).toBe(anchor > head);
  });

  it("preserves spaces inside an existing code span", () => {
    const view = editor("before `` quiet `` after", 10, 15);
    toggleFormat("code")(view);
    expect(view.state.doc.toString()).toBe("before  quiet  after");
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe("quiet");
  });

  it("removes multi-backtick delimiters around content containing backticks", () => {
    const view = editor("before ``a `word` b`` after", 9, 19);
    toggleFormat("code")(view);
    expect(view.state.doc.toString()).toBe("before a `word` b after");
  });

  it.each([
    ["a `word` b", "``a `word` b``"],
    ["a ``word`` b", "```a ``word`` b```"],
    ["`open", "`` `open ``"],
    ["close`", "`` close` ``"],
  ])("wraps backticks safely and toggles back: %s", (text, marked) => {
    const view = editor(text);
    toggleFormat("code")(view);
    expect(view.state.doc.toString()).toBe(marked);
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe(text);
    toggleFormat("code")(view);
    expect(view.state.doc.toString()).toBe(text);
  });

  it("removes a padded inline code span when its delimiters are selected", () => {
    const view = editor("`` `open ``");
    toggleFormat("code")(view);
    expect(view.state.doc.toString()).toBe("`open");
  });

  it("toggles an empty inline code placeholder without changing surrounding text", () => {
    const view = editor("night", 2, 2);
    toggleFormat("code")(view);
    expect(view.state.doc.toString()).toBe("ni``ght");
    expect(view.state.selection.main.head).toBe(3);
    toggleFormat("code")(view);
    expect(view.state.doc.toString()).toBe("night");
    expect(view.state.selection.main.head).toBe(2);
  });
});

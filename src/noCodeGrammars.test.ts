import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { ensureSyntaxTree } from "@codemirror/language";
import type { SyntaxNode } from "@lezer/common";
import { CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { html, htmlCompletionSource } from "@codemirror/lang-html";
import { css } from "@codemirror/lang-css";

const doc = [
  "She left a note: <!-- check this -->",
  "",
  '<p style="color: red" onclick="go()">Hello</p>',
  "",
  "<script>let x = 1;</script>",
  "",
  "<style>p { margin: 0 }</style>",
  "",
  "Plain *prose* after it.",
].join("\n");

// The node at the start of `needle` and its ancestors, entering nested HTML trees.
function path(state: EditorState, needle: string): string[] {
  const tree = ensureSyntaxTree(state, state.doc.length, 5000)!;
  const names: string[] = [];
  for (let node: SyntaxNode | null = tree.resolveInner(state.doc.toString().indexOf(needle), 1); node; node = node.parent) {
    names.push(node.name);
  }
  return names;
}

describe("editor without CSS and JavaScript grammars", () => {
  it("swaps in the plain-text stand-in", () => {
    expect(css().support).toEqual([]);
  });

  it("still parses chapters with inline HTML, scripts and styles", () => {
    const state = EditorState.create({ doc, extensions: markdown({ base: markdownLanguage }) });
    expect(path(state, "<!--")[0]).toBe("Comment");
    expect(path(state, "p style")[0]).toBe("TagName");
    expect(path(state, "style=")[0]).toBe("AttributeName");
    expect(path(state, "Hello")[0]).toBe("Text");
    expect(path(state, "</style>").slice(0, 2)).toEqual(["StartCloseTag", "CloseTag"]);
    expect(path(state, "prose")[0]).toBe("Emphasis");
    // Code inside tags and attributes is now plain text inside its element.
    for (const code of ["let x", "margin", "color", "go()"]) {
      const names = path(state, code);
      expect(names[0]).toBe("");
      expect(names).not.toContain("Script");
      expect(names).not.toContain("StyleSheet");
      expect(names).not.toContain("Styles");
    }
  });

  it("still completes HTML tags", async () => {
    const state = EditorState.create({ doc: "<", selection: { anchor: 1 }, extensions: html() });
    const result = (await htmlCompletionSource(new CompletionContext(state, 1, true))) as CompletionResult;
    expect(result.options.map((o) => o.label)).toContain("p");
  });
});

// Stands in for @codemirror/lang-css and @codemirror/lang-javascript (see
// vite.config.ts). The markdown editor needs @codemirror/lang-html for inline
// HTML, which loads both just to highlight <script> and <style> contents and
// style=/on*= attributes, which never come up in a novel. Here that text parses
// as plain text instead, so ~130 KB of grammars stay out of the editor.
//
// Exports only what @codemirror/lang-html uses. Anything needing real CSS or
// JavaScript highlighting would have to drop the alias first.
import { NodeType, Parser, Tree, type Input, type PartialParse, type TreeFragment } from "@lezer/common";

class PlainTextParser extends Parser {
  createParse(_input: Input, _fragments: readonly TreeFragment[], ranges: readonly { from: number; to: number }[]): PartialParse {
    const length = ranges[ranges.length - 1].to - ranges[0].from;
    return {
      parsedPos: ranges[ranges.length - 1].to,
      stoppedAt: null,
      stopAt() {},
      advance: () => new Tree(NodeType.none, [], [], length),
    };
  }

  configure(): PlainTextParser {
    return this;
  }
}

const plain = { parser: new PlainTextParser() };
const noSupport = () => ({ support: [] });

export const cssLanguage = plain;
export const css = noSupport;
export const javascriptLanguage = plain;
export const typescriptLanguage = plain;
export const jsxLanguage = plain;
export const tsxLanguage = plain;
export const javascript = noSupport;

import { describe, expect, it } from "vitest";
import { findAnchor } from "../shared/anchors";
import { PASSAGE_TOO_LONG, passageFromSelection, textOffset, type SelectionNode } from "./readerSelection";

function text(value: string): SelectionNode {
  return { parentNode: null, childNodes: [], textContent: value };
}
function element(...children: SelectionNode[]): SelectionNode {
  const node: SelectionNode = { parentNode: null, childNodes: children, get textContent() { return children.map((c) => c.textContent).join(""); } };
  for (const child of children) child.parentNode = node;
  return node;
}

describe("reader page selection", () => {
  const content = "It was late. The lamp was lit.\nShe waited.";

  it("maps a selection in the manuscript's single text node to the quote", () => {
    const node = text(content);
    const pre = element(node);
    const from = textOffset(pre, node, content.indexOf("lamp"));
    const to = textOffset(pre, node, content.indexOf(" was lit"));
    const result = passageFromSelection(content, from, to);
    expect(result).toEqual({ anchor: { quote: "lamp", prefix: "It was late. The ", suffix: " was lit.\nShe waited." } });
    expect(findAnchor(content, (result as { anchor: Parameters<typeof findAnchor>[1] }).anchor)).toEqual({ from: 17, to: 21 });
  });

  it("counts element boundaries and nested nodes, and ignores nodes outside the manuscript", () => {
    const a = text("It was late. ");
    const b = text("The lamp was lit.");
    const pre = element(a, element(b));
    expect(textOffset(pre, b, 4)).toBe(17);
    expect(textOffset(pre, pre, 1)).toBe(13);
    expect(textOffset(pre, text("elsewhere"), 2)).toBeNull();
  });

  it("orders backwards selections, skips empty ones and refuses long passages", () => {
    expect(passageFromSelection(content, 21, 17)).toMatchObject({ anchor: { quote: "lamp" } });
    expect(passageFromSelection(content, 5, 5)).toBeNull();
    expect(passageFromSelection(content, null, 4)).toBeNull();
    expect(passageFromSelection("x".repeat(2500), 0, 2001)).toEqual({ error: PASSAGE_TOO_LONG });
  });
});

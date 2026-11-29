import { makeAnchor, type TextAnchor } from "../shared/anchors";

/** The parts of a DOM node the offset walk needs, so tests can use plain objects. */
export interface SelectionNode {
  parentNode: SelectionNode | null;
  childNodes: ArrayLike<SelectionNode>;
  textContent: string | null;
}

export const PASSAGE_TOO_LONG = "Select a shorter passage (2,000 characters or fewer).";

/**
 * The text offset in `root` of a selection boundary (node, offset), counting the text of
 * everything before it. Returns null when the boundary is outside `root`. The reader page
 * renders a chapter as one `<pre>` text node, so this is usually that node's own offset.
 */
export function textOffset(root: SelectionNode, node: SelectionNode, offset: number): number | null {
  let total: number;
  let current: SelectionNode;
  if (node.childNodes.length === 0 && node.textContent !== null && node !== root) {
    total = offset; // a text node: the offset counts characters
    current = node;
  } else {
    total = 0; // an element: the offset counts its children
    for (let i = 0; i < offset && i < node.childNodes.length; i++) total += node.childNodes[i].textContent?.length ?? 0;
    current = node;
  }
  while (current !== root) {
    const parent = current.parentNode;
    if (!parent) return null;
    for (let i = 0; i < parent.childNodes.length && parent.childNodes[i] !== current; i++) {
      total += parent.childNodes[i].textContent?.length ?? 0;
    }
    current = parent;
  }
  return total;
}

export type PassageSelection = { anchor: TextAnchor } | { error: string } | null;

/** Turn a selection inside the manuscript into an anchor on the text the link serves. */
export function passageFromSelection(content: string, from: number | null, to: number | null): PassageSelection {
  if (from === null || to === null) return null;
  const start = Math.min(from, to);
  const end = Math.max(from, to);
  if (end <= start || !content.slice(start, end).trim()) return null;
  if (end - start > 2000) return { error: PASSAGE_TOO_LONG };
  return { anchor: makeAnchor(content, start, end) };
}

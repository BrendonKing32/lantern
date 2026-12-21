import { describe, expect, it } from "vitest";
import { stillTyping } from "./grammar";

const at = (head: number) => ({ empty: true, head });

describe("stillTyping", () => {
  const word = { from: 3, to: 10 };

  it("holds back a word that ends at the caret", () => {
    expect(stillTyping(word, at(10), true)).toBe(true);
  });

  it("marks the word once the caret is past it, inside it or before it", () => {
    for (const head of [11, 6, 3, 0]) expect(stillTyping(word, at(head), true)).toBe(false);
  });

  it("marks the word when the writer has selected text or left the editor", () => {
    expect(stillTyping(word, { empty: false, head: 10 }, true)).toBe(false);
    expect(stillTyping(word, at(10), false)).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { countWords } from "./wordcount";

describe("countWords", () => {
  it("counts prose in Markdown", () => {
    expect(countWords("# One two\n\nA paragraph with three words.")).toBe(7);
  });

  it("counts link text but excludes images and fenced code", () => {
    expect(countWords("A [named link](https://example.com) ![alt](image.png)\n\n```js\nconst hidden = true;\n```")).toBe(3);
  });

  it("handles Unicode and punctuation", () => {
    expect(countWords("Café naïve — déjà vu")).toBe(4);
    expect(countWords("Don't stop—it's writer's work")).toBe(5);
  });

  it("does not count underline tags as writing or split an underlined word", () => {
    expect(countWords("<u>**Quiet** night</u>")).toBe(2);
    expect(countWords("under<u>lined</u>")).toBe(1);
  });
});

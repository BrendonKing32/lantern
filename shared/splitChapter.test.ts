import { describe, expect, it } from "vitest";
import { splitChapterText } from "./splitChapter";

/** Split at the | in the text. */
const at = (marked: string, title?: string) => splitChapterText(marked.replace("|", ""), marked.indexOf("|"), title);
const halves = (marked: string) => {
  const split = at(marked);
  return split && [split.first, split.second];
};

describe("splitChapterText", () => {
  it.each([
    ["at the end of a paragraph", "One.|\n\nTwo.\n", ["One.", "Two.\n"]],
    ["at the start of a paragraph", "One.\n\n|Two.\n", ["One.", "Two.\n"]],
    ["on a blank line among several", "One.\n \n|\n\t\n\nTwo.", ["One.", "Two."]],
    ["inside a sentence", "One two |three four.", ["One two ", "three four."]],
    ["between two lines of a paragraph", "One\n|two", ["One", "two"]],
    ["above a break", "One.|\n\n***\n\nTwo.", ["One.", "Two."]],
    ["on the blank line above a break", "One.\n|\n* * *\n\nTwo.", ["One.", "Two."]],
    ["inside a break", "One.\n\n*|**\n\nTwo.", ["One.", "Two."]],
    ["below a break", "One.\n\n---\n\n\n|Two.", ["One.", "Two."]],
    ["at a lone # break", "One.\n\n#\n\n|Two.", ["One.", "Two."]],
    ["near a break, but not at it", "One.\n\nMore.|\n\nTwo.\n\n***\n\nThree.", ["One.\n\nMore.", "Two.\n\n***\n\nThree."]],
    ["in an indent, which stays with its line", "One.\n\n  |  Two.", ["One.", "    Two."]],
    ["in trailing spaces, which stay with their line", "One. | \n\nTwo.", ["One.  ", "Two."]],
    ["in CRLF text", "One.\r\n\r\n***\r\n\r\n|Two.\r\n\r\nThree.\r\n", ["One.", "Two.\r\n\r\nThree.\r\n"]],
    ["between a CR and its LF", "One.\r|\n\r\nTwo.\r\nMore.", ["One.", "Two.\r\nMore."]],
    ["at a paragraph in CRLF text", "One.\r\nMore.|\r\n\r\nTwo.", ["One.\r\nMore.", "Two."]],
  ])("cuts %s", (_where, marked, expected) => {
    expect(halves(marked)).toEqual(expected);
  });

  it("takes out only one break when two are together", () => {
    expect(halves("One.\n\n***\n\n|***\n\nTwo.")).toEqual(["One.", "***\n\nTwo."]);
  });

  it("says which passages go to the second half", () => {
    const text = "One.\n\n***\n\nTwo |two.\n\n***\n\nThree.";
    expect(at(text)?.secondFrom).toBe(2);
    expect(at("One.\n\n***\n\n|Two.\n\n***\n\nThree.")?.secondFrom).toBe(1);
  });

  it.each([
    ["the start", "|One."], ["the end", "One.|"], ["the last break", "One.\n\n***|\n\n"], ["leading blank lines", "\n\n|One."],
    ["the middle of an emoji", "One \uD83D|\uDE00 two."],
  ])("refuses a cut at %s", (_where, marked) => {
    expect(halves(marked)).toBeNull();
  });

  it("refuses an offset outside the text", () => {
    for (const offset of [-1, 99, 1.5, Number.NaN]) expect(splitChapterText("One. Two.", offset)).toBeNull();
  });
});

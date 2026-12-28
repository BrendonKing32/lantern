import { describe, expect, it } from "vitest";
import { isJoinedText, joinChapterText, openingHeading } from "./joinChapters";
import { splitChapterText } from "./splitChapter";

describe("joinChapterText", () => {
  it.each([
    ["no blank lines", "One.", "Two.", "One.\n\n***\n\nTwo.", "One.\n\nTwo."],
    ["a last newline", "One.\n", "Two.\n", "One.\n\n***\n\nTwo.\n", "One.\n\nTwo.\n"],
    ["blank lines on both sides", "One.\n\n", "\n\nTwo.", "One.\n\n***\n\nTwo.", "One.\n\n\n\nTwo."],
    ["one newline on each side", "One.\n", "\nTwo.", "One.\n\n***\n\nTwo.", "One.\n\nTwo."],
    ["trailing spaces and an indent", "One.  ", "  Two.", "One.  \n\n***\n\n  Two.", "One.  \n\n  Two."],
    ["spaces on the last blank line", "One.\n\n    ", "Two.", "One.\n\n    \n***\n\nTwo.", "One.\n\n    \nTwo."],
    ["CRLF in the first", "Zero.\r\n\r\nOne.", "Two.", "Zero.\r\n\r\nOne.\r\n\r\n***\r\n\r\nTwo.", "Zero.\r\n\r\nOne.\r\n\r\nTwo."],
    ["CRLF only in the second", "One.", "Two.\r\nThree.", "One.\r\n\r\n***\r\n\r\nTwo.\r\nThree.", "One.\r\n\r\nTwo.\r\nThree."],
    ["a blank first chapter", "\n", "Two.", "Two.", "Two."],
    ["a blank second chapter", "One.\n", " \n", "One.\n", "One.\n"],
  ])("adds only what is missing with %s", (_what, first, second, withBreak, blank) => {
    for (const [separator, breakLine, text] of [["break", "***", withBreak], ["blank", null, blank]] as const) {
      const joined = joinChapterText(first, second, breakLine);
      expect(joined.text).toBe(text);
      if (second.trim()) expect(joined.text.slice(joined.secondStart)).toBe(second);
      expect(isJoinedText(text, first, second, separator)).toBe(true);
      expect(isJoinedText(`${text}!`, first, second, separator)).toBe(false);
    }
  });

  it("tells a break from a blank line", () => {
    expect(isJoinedText("One.\n\nTwo.", "One.", "Two.", "break")).toBe(false);
    expect(isJoinedText("One.\n\n#\n\nTwo.", "One.", "Two.", "break")).toBe(true);
    expect(isJoinedText("One.\n\n#\n\nTwo.", "One.", "Two.", "blank")).toBe(false);
    expect(isJoinedText("One.", "One.", "One.", "break")).toBe(false);
  });

  it.each([["\n"], ["\r\n"]])("undoes a split", (eol) => {
    const text = ["One.", "", "Two.  ", "", "* * *", "", "  Three.", "", "Four.", ""].join(eol);
    for (const [cut, breakLine] of [["Two.", null], ["Three.", "* * *"], ["Four.", null]] as const) {
      const parts = splitChapterText(text, text.indexOf(cut))!;
      expect(joinChapterText(parts.first, parts.second, breakLine).text).toBe(text);
    }
  });
});

describe("openingHeading", () => {
  it.each([
    ["a heading", "# The tide\n\nMara waited.", "The tide"],
    ["blank lines first and a link in it", "\r\n\r\n## At [[Mara|her]] door ##\r\nShe knocked.", "At her door"],
    ["an underlined heading", "The tide\n===\n\nMara waited.", "The tide"],
    ["writing before the heading", "Mara waited.\n\n# The tide", null],
    ["a scene break", "#\n\nMara waited.", null],
    ["no text", " \n", null],
  ])("finds the heading a chapter opens with: %s", (_what, text, heading) => {
    expect(openingHeading(text)).toBe(heading);
  });
});

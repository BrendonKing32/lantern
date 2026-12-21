import { describe, expect, it } from "vitest";
import { countWords } from "../../shared/wordcount";
import { chapterSentences } from "../readAloud";
import { readableText, wordsIn } from "./readable";

const SAMPLE = [
  "# The ford",
  "",
  "She *saw* [[Mara|her sister]] and [[Tom]] at the [inn](http://x.example/saw).",
  "![a saw](saw.png) Then **they** `left`, <u>quietly</u>.",
  "",
  "***",
  "",
  "> He “didn’t” know, ~~not~~ really. https://saw.example/felt",
  "1. First",
  "- second <!-- felt",
  "still hidden --> shown",
  "",
  "#",
  "```",
  "saw felt",
  "```",
  "The _end_.",
].join("\n");

describe("readableText", () => {
  const readable = readableText(SAMPLE);

  it("keeps the length and the line breaks", () => {
    expect(readable).toHaveLength(SAMPLE.length);
    for (let i = 0; i < SAMPLE.length; i++) expect(readable[i] === "\n").toBe(SAMPLE[i] === "\n");
  });

  it("changes nothing it leaves, so every word is where it was written", () => {
    for (let i = 0; i < SAMPLE.length; i++) if (readable[i] !== " ") expect(readable[i]).toBe(SAMPLE[i]);
  });

  it("leaves only the words a reader sees", () => {
    expect(wordsIn(readable).map((w) => w.text)).toEqual(
      "She saw her sister and Tom at the inn Then they left quietly He didn’t know not really First second shown The end".split(" "),
    );
  });

  it("closes unfinished code and comments at the end of the chapter", () => {
    expect(readableText("One <!-- two\nthree").trim()).toBe("One");
    expect(readableText("One\n```\ntwo").trim()).toBe("One");
  });
});

describe("wordsIn", () => {
  it("counts the words countWords does, and compares them in lower case with straight apostrophes", () => {
    const text = "Don’t stop—it’s Mara's well-worn coat, 3 times.";
    expect(wordsIn(text)).toHaveLength(countWords(text));
    expect(wordsIn(text)[0]).toEqual({ from: 0, to: 5, text: "Don’t", plain: "don't" });
  });
});

describe("chapterSentences", () => {
  it("lists every sentence once, in one piece however long, without headings and breaks", () => {
    const long = `She walked${", and walked".repeat(50)}.`;
    const text = `# One\n\nMr. Hale came in. He sat.\n\n***\n\n${long} Then she slept.`;
    expect(chapterSentences(text).map((s) => text.slice(s.from, s.to))).toEqual(["Mr. Hale came in.", "He sat.", long, "Then she slept."]);
  });
});

import { describe, expect, it } from "vitest";
import { buildSample, sampleEnds } from "./sample";

const words = (n: number, w = "word") => Array.from({ length: n }, () => w).join(" ");
const book = [
  { title: "One", content: `${words(100)}\n\n${words(100)}\n\n***\n\n${words(100)}` },
  { title: "Two", content: `${words(100)}\n\n${words(100)}` },
  { title: "Three", content: `She closed the door behind her quietly.\n\n${words(100)}` },
];

describe("buildSample", () => {
  it("takes whole chapters", () => {
    const s = buildSample(book, "chapters", 2);
    expect(s.chapters.map((c) => c.title)).toEqual(["One", "Two"]);
    expect(s.chapters[0].content).toBe(book[0].content);
    expect(s.words).toBe(500);
  });

  it("cuts at whole paragraphs for words, keeping scene breaks inside", () => {
    const s = buildSample(book, "words", 350);
    expect(s.chapters.map((c) => c.title)).toEqual(["One"]);
    expect(s.chapters[0].content).toBe(book[0].content);
    expect(s.words).toBe(300);
    const across = buildSample(book, "words", 450);
    expect(across.chapters.map((c) => c.title)).toEqual(["One", "Two"]);
    expect(across.words).toBe(400);
  });

  it("counts pages at 250 words", () => {
    expect(buildSample(book, "pages", 2).words).toBe(500);
  });

  it("always keeps at least one paragraph, and drops a break left at the cut", () => {
    expect(buildSample(book, "words", 10).words).toBe(100);
    const s = buildSample(book, "words", 200);
    expect(s.chapters[0].content).toBe(`${words(100)}\n\n${words(100)}`);
  });

  it("sends the whole manuscript with no sample, and says where it ends", () => {
    const s = buildSample(book, "", null);
    expect(s.chapters).toHaveLength(3);
    expect(sampleEnds(buildSample(book, "chapters", 3))).toBe("Ends in chapter 3, ‘word word word word word…’ · 607 words");
    expect(sampleEnds(buildSample([{ title: "Three", content: "She closed the door behind her quietly." }], "words", 5)))
      .toBe("Ends in chapter 1, ‘She closed the door behind…’ · 7 words");
    expect(sampleEnds(buildSample([], "chapters", 3))).toBe("Nothing to send yet.");
  });
});

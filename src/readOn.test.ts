import { describe, expect, it } from "vitest";
import { chapterToRead } from "./readOn";
import type { ChapterMeta } from "../shared/types";

const chapter = (id: string, word_count: number) => ({ id, title: id, word_count }) as ChapterMeta;
const words = (c: ChapterMeta) => c.word_count;
const none = async () => false;

describe("the next chapter to read", () => {
  const book = [chapter("a", 10), chapter("b", 0), chapter("c", 5), chapter("d", 0)];

  it("skips chapters with no words", async () => {
    expect((await chapterToRead(book, "a", words, none))?.id).toBe("c");
  });

  it("doesn't skip writing only this device has", async () => {
    expect((await chapterToRead(book, "a", words, async (id) => id === "b"))?.id).toBe("b");
  });

  it("is null at the end of the book, or when the chapter has gone", async () => {
    expect(await chapterToRead(book, "c", words, none)).toBeNull();
    expect(await chapterToRead(book, "d", words, none)).toBeNull();
    expect(await chapterToRead(book, "gone", words, none)).toBeNull();
  });
});

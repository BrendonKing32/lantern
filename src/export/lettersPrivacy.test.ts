import { strFromU8, unzipSync } from "fflate";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChapterMeta, LetterMeta, ProjectDetail } from "../../shared/types";
import { api } from "../api";
import { chapterTexts, exportBook, type ExportFormat } from "./index";

const manuscript = "A lantern glows.";
const letterText = "Dear agent, my secret pitch.";
vi.mock("../local", () => ({ drafts: { read: async () => null } }));
vi.mock("../sync", () => ({
  loadChapter: async () => ({ data: { content: manuscript }, offline: false }),
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const letter: LetterMeta = {
  id: "l", project_id: "p", kind: "query", name: "Confidential query", word_count: 5, version: 1, position: 0,
  created_at: "", updated_at: "",
};
const chapter = { id: "c", title: "Chapter", act_id: null } as ChapterMeta;
const detail: ProjectDetail = {
  project: { id: "p", title: "Book", created_at: "", updated_at: "", target_words: null, target_date: null, dialect: "american" },
  chapters: [chapter], acts: [],
};

/** Export the book and return each file in the archive as text, so zip timestamps don't matter. */
async function exportFiles(format: ExportFormat): Promise<Record<string, string>> {
  let exported: Blob | undefined;
  vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
    exported = blob as Blob;
    return "blob:test";
  });
  vi.stubGlobal("document", { createElement: () => ({ click() {}, remove() {} }), body: { append() {} } });
  vi.stubGlobal("window", { setTimeout() {} });
  await exportBook(detail, format, "", await chapterTexts(detail));
  const files = unzipSync(new Uint8Array(await exported!.arrayBuffer()));
  return Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, strFromU8(bytes)]));
}

describe("letter privacy in exports", () => {
  it.each(["md", "docx", "epub"] as const)("exports the same %s whether or not the novel has letters", async (format) => {
    const without = await exportFiles(format);
    vi.restoreAllMocks();

    const list = vi.spyOn(api, "letters").mockResolvedValue([letter]);
    const read = vi.spyOn(api, "letter").mockResolvedValue({ ...letter, content: letterText });
    const withLetters = await exportFiles(format);

    expect(withLetters).toEqual(without);
    for (const text of Object.values(withLetters)) {
      expect(text).not.toContain("secret pitch");
      expect(text).not.toContain(letter.name);
    }
    expect(list).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });
});

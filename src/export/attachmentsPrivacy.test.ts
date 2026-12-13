import { strFromU8, unzipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Attachment, ChapterMeta, ProjectDetail } from "../../shared/types";
import { api } from "../api";
import { chapterTexts, exportBook, type ExportFormat } from "./index";

const manuscript = "A lantern glows.";
vi.mock("../local", () => ({ drafts: { read: async () => null } }));
vi.mock("../sync", () => ({
  loadChapter: async () => ({ data: { content: manuscript }, offline: false }),
}));

// The docx stamps its creation time to the second; freeze the clock so two
// exports compare equal even when they straddle a second boundary.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const attachment: Attachment = {
  id: "a", project_id: "p", entry_id: "e", scene_id: null, name: "Private map.jpg", caption: "Private map caption",
  kind: "image", content_type: "image/jpeg", bytes: 42, width: 10, height: 10, has_thumb: false, position: 0,
  created_at: "", updated_at: "",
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
  const chapter = { id: "c", title: "Chapter", act_id: null } as ChapterMeta;
  const detail: ProjectDetail = {
    project: { id: "p", title: "Book", created_at: "", updated_at: "", target_words: null, target_date: null, dialect: "american" },
    chapters: [chapter], acts: [],
  };
  await exportBook(detail, format, "", await chapterTexts(detail));
  const files = unzipSync(new Uint8Array(await exported!.arrayBuffer()));
  return Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, strFromU8(bytes)]));
}

describe("attachment privacy in exports", () => {
  it.each(["md", "docx", "epub"] as const)("exports the same %s whether or not the novel has attachments", async (format) => {
    const without = await exportFiles(format);
    vi.restoreAllMocks();

    const list = vi.spyOn(api, "listAttachments").mockResolvedValue([attachment]);
    const usage = vi.spyOn(api, "attachmentUsage").mockResolvedValue({ used: 42, limit: 1, per_file: 1 });
    const withAttachments = await exportFiles(format);

    expect(withAttachments).toEqual(without);
    expect(Object.values(withAttachments).some((text) => text.includes("lantern glows"))).toBe(true);
    for (const text of Object.values(withAttachments)) expect(text).not.toContain("Private map");
    expect(list).not.toHaveBeenCalled();
    expect(usage).not.toHaveBeenCalled();
  });
});

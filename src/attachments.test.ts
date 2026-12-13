import { describe, expect, it } from "vitest";
import type { Attachment } from "../shared/types";
import {
  attachmentCounts,
  deleteConfirm,
  firstImage,
  formatBytes,
  moveAttachment,
  ownerAttachments,
  peekAttachments,
  privacyLine,
  replaceOwner,
  stepIndex,
} from "./attachments";

const attachment = (over: Partial<Attachment> = {}): Attachment => ({
  id: "a", project_id: "p", entry_id: "e", scene_id: null, name: "map.jpg", caption: "", kind: "image",
  content_type: "image/jpeg", bytes: 1000, width: 10, height: 10, has_thumb: true, position: 0,
  created_at: "", updated_at: "", ...over,
});

describe("attachment helpers", () => {
  it("lists an owner's attachments in position order and replaces only theirs", () => {
    const list = [
      attachment({ id: "b", position: 1 }),
      attachment({ id: "a", position: 0 }),
      attachment({ id: "s", entry_id: null, scene_id: "s1" }),
    ];
    expect(ownerAttachments(list, { entry_id: "e" }).map((a) => a.id)).toEqual(["a", "b"]);
    expect(ownerAttachments(list, { scene_id: "s1" }).map((a) => a.id)).toEqual(["s"]);
    expect(replaceOwner(list, { entry_id: "e" }, []).map((a) => a.id)).toEqual(["s"]);
    expect(attachmentCounts(list)).toEqual(new Map([["e", 2], ["s1", 1]]));
  });

  it("finds the first image, skipping PDFs", () => {
    const pdf = attachment({ id: "p", kind: "pdf" });
    expect(firstImage([pdf, attachment({ id: "i", position: 1 })])?.id).toBe("i");
    expect(firstImage([pdf])).toBeNull();
  });

  it("formats sizes", () => {
    expect(formatBytes(1)).toBe("1 byte");
    expect(formatBytes(512)).toBe("512 bytes");
    expect(formatBytes(120 * 1024)).toBe("120 KB");
    expect(formatBytes(2.4 * 1024 * 1024)).toBe("2.4 MB");
    expect(formatBytes(20 * 1024 * 1024)).toBe("20 MB");
    expect(formatBytes(1024 * 1024 * 1024)).toBe("1 GB");
  });

  it("says how much is used, and that attachments are private", () => {
    expect(privacyLine({ used: 120 * 1024 * 1024, limit: 1024 * 1024 * 1024, per_file: 1 })).toBe(
      "Attachments are private: they're not in exports, review links or search. 120 MB of 1 GB used.",
    );
    expect(privacyLine(null)).toBe("Attachments are private: they're not in exports, review links or search.");
  });

  it("moves left and right, and not past either end", () => {
    const list = [attachment({ id: "a" }), attachment({ id: "b", position: 1 }), attachment({ id: "c", position: 2 })];
    expect(moveAttachment(list, "b", -1)?.map((a) => [a.id, a.position])).toEqual([["b", 0], ["a", 1], ["c", 2]]);
    expect(moveAttachment(list, "b", 1)?.map((a) => a.id)).toEqual(["a", "c", "b"]);
    expect(moveAttachment(list, "a", -1)).toBeNull();
    expect(moveAttachment(list, "c", 1)).toBeNull();
  });

  it("caps the peek at six images and lists PDFs apart", () => {
    const list = [
      ...Array.from({ length: 10 }, (_, i) => attachment({ id: `i${i}`, position: i })),
      attachment({ id: "doc", kind: "pdf", position: 10 }),
    ];
    const shown = peekAttachments(list);
    expect(shown.images.map((a) => a.id)).toEqual(["i0", "i1", "i2", "i3", "i4", "i5"]);
    expect(shown.more).toBe(4);
    expect(shown.pdfs.map((a) => a.id)).toEqual(["doc"]);
    expect(peekAttachments([])).toEqual({ images: [], more: 0, pdfs: [] });
  });

  it("steps through the viewer, stopping at the first and last", () => {
    expect(stepIndex(0, 3, -1)).toBe(0);
    expect(stepIndex(0, 3, 1)).toBe(1);
    expect(stepIndex(2, 3, 1)).toBe(2);
  });

  it("names the attachments in a delete confirm", () => {
    expect(deleteConfirm("Delete ‘Mara’?", 0)).toBe("Delete ‘Mara’?");
    expect(deleteConfirm("Delete ‘Mara’?", 1)).toBe("Delete ‘Mara’? Its attachment will be deleted too.");
    expect(deleteConfirm("Delete ‘Mara’?", 3)).toBe("Delete ‘Mara’? Its 3 attachments will be deleted too.");
  });
});

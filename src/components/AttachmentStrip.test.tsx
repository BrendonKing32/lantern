import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Attachment, BibleEntry } from "../../shared/types";
import { AttachmentStrip } from "./AttachmentStrip";
import { AttachmentViewer } from "./AttachmentViewer";
import { LinkPeek } from "./LinkPeek";
import { entryDeleteConfirm } from "./BibleView";

const attachment = (over: Partial<Attachment> = {}): Attachment => ({
  id: "a", project_id: "p", entry_id: "e", scene_id: null, name: "harbour-map.jpg", caption: "", kind: "image",
  content_type: "image/jpeg", bytes: 1000, width: 10, height: 10, has_thumb: true, position: 0,
  created_at: "", updated_at: "", ...over,
});
const image = attachment({ caption: "The harbour at dawn" });
const pdf = attachment({ id: "d", name: "deeds.pdf", kind: "pdf", content_type: "application/pdf", bytes: 2.4 * 1024 * 1024, has_thumb: false, position: 1 });
const strip = (attachments: Attachment[], offline = false) =>
  renderToStaticMarkup(<AttachmentStrip projectId="p" owner={{ entry_id: "e" }} attachments={attachments} offline={offline} onChange={() => {}} />);

describe("attachment strip", () => {
  it("shows image thumbnails and PDF tiles with their size", () => {
    const html = strip([image, pdf]);
    expect(html).toContain('src="/api/attachments/a/thumb"');
    expect(html).toContain('alt="The harbour at dawn"');
    expect(html).toContain('loading="lazy"');
    expect(html).toContain("deeds.pdf");
    expect(html).toContain("2.4 MB");
    expect(html).toContain('title="Opens in a new tab"');
    expect(html).toContain("Edit caption");
    expect(html).toContain("Move left");
    expect(html).toContain("Remove…");
    expect(html).toContain("Attachments are private: they&#x27;re not in exports, review links or search.");
  });

  it("shows the original scaled down when there's no thumbnail, and the name as alt without a caption", () => {
    const html = strip([attachment({ has_thumb: false })]);
    expect(html).toContain('src="/api/attachments/a"');
    expect(html).toContain('alt="harbour-map.jpg"');
  });

  it("disables attaching and changes offline, and says why", () => {
    const html = strip([image], true);
    expect(html).toContain("Connect to the internet to change attachments.");
    expect(html).toMatch(/<button type="button" class="btn btn-quiet" disabled=""[^>]*>Attach<\/button>/);
    expect(html).toMatch(/disabled=""[^>]*>Edit caption/);
    expect(html).toMatch(/disabled=""[^>]*>Remove…/);
    // Downloading still works from the cache.
    expect(html).toContain("?download=1");
  });

  it("disables moving past either end", () => {
    const html = strip([image, attachment({ id: "b", position: 1 })]);
    expect(html.match(/disabled=""[^>]*>Move left/g)).toHaveLength(1);
    expect(html.match(/disabled=""[^>]*>Move right/g)).toHaveLength(1);
  });
});

describe("attachment viewer", () => {
  it("opens on the chosen image, with Previous disabled at the first", () => {
    const list = [image, attachment({ id: "b", name: "b.png", position: 1 })];
    const first = renderToStaticMarkup(<AttachmentViewer attachments={list} startId="a" onClose={() => {}} />);
    expect(first).toContain('src="/api/attachments/a"');
    expect(first).toContain("1 of 2");
    expect(first).toMatch(/disabled=""[^>]*>Previous/);
    const last = renderToStaticMarkup(<AttachmentViewer attachments={list} startId="b" onClose={() => {}} />);
    expect(last).toContain("2 of 2");
    expect(last).toMatch(/disabled=""[^>]*>Next/);
  });
});

describe("link peek attachments", () => {
  const entry: BibleEntry = { id: "e", project_id: "p", kind: "place", name: "Harbour", aliases: [], body: "", born: "", created_at: "", updated_at: "" };
  const peek = (attachments: Attachment[]) => renderToStaticMarkup(
    <LinkPeek name="Harbour" entry={entry} offline={false} attachments={attachments} onEdit={() => {}} onCreate={async () => {}} onClose={() => {}} />,
  );

  it("shows images first, capped at six, then lists PDFs", () => {
    const images = Array.from({ length: 10 }, (_, i) => attachment({ id: `i${i}`, position: i }));
    const html = peek([...images, pdf]);
    expect(html.match(/<img /g)).toHaveLength(6);
    expect(html).toContain("and 4 more");
    expect(html.indexOf("<img")).toBeLessThan(html.indexOf("deeds.pdf"));
    expect(html).toContain('target="_blank"');
    expect(html).not.toContain("Attach");
  });

  it("shows nothing extra when there are none", () => {
    const html = peek([]);
    expect(html).not.toContain("<img");
    expect(html).not.toContain("more");
    expect(html).not.toContain("peek-pdfs");
  });
});

describe("entry delete confirm", () => {
  it("names the attachment count", () => {
    expect(entryDeleteConfirm("Mara", 3)).toContain("Its 3 attachments will be deleted too.");
    expect(entryDeleteConfirm("Mara", 0)).not.toContain("attachment");
  });
});

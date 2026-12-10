import { describe, expect, it } from "vitest";
import { DEFAULT_PUBLICATION, PRINT_TRIMS } from "../../shared/types";
import type { Book } from "./model";
import { buildPdf, pdfDefinition } from "./pdf";

const book: Book = {
  id: "novel", title: "The Lantern", author: "A. Writer", words: 2,
  chapters: [{ title: "Opening", part: "Part One", blocks: [{ kind: "para", runs: [{ text: "A beginning." }] }] }],
};

describe("buildPdf", () => {
  it("creates a downloadable PDF with a title page and formatted chapter", async () => {
    const blob = await buildPdf({
      id: "novel-id",
      title: "The Lantern",
      author: "A. Writer",
      words: 4,
      chapters: [{ title: "First Chapter", blocks: [{ kind: "para", runs: [{ text: "A beginning.", underline: true, strike: true }] }] }],
    });

    expect(blob.type).toBe("application/pdf");
    const bytes = new Uint8Array(await blob.arrayBuffer());
    expect(new TextDecoder().decode(bytes.slice(0, 8))).toContain("%PDF-");
  });

  it.each(PRINT_TRIMS)("creates a real print PDF at $label with embedded fonts", async (trim) => {
    const print = { ...book, publication: {
      ...DEFAULT_PUBLICATION, trim: trim.id, dedication: "*For you*",
      acknowledgements: "Thank you.", about_author: "My life.",
    } };
    const definition = pdfDefinition(print);
    expect(definition.pageSize).toEqual({ width: trim.width, height: trim.height });
    expect(definition.pageMargins).toEqual([54, 54, 54, 54]);
    const blob = await buildPdf(print);
    const text = new TextDecoder().decode(await blob.arrayBuffer());
    expect(text).toContain("%PDF-");
    expect(text).toContain(`/MediaBox [0 0 ${trim.width} ${trim.height}]`);
    expect(text).toContain("/FontFile2");
    // Title, dedication, act, chapter, acknowledgements and about the author.
    expect(text).toMatch(/\/Count 6\b/);
  });

  it("keeps ordered matter and chapters on separate pages, and numbers after the title", () => {
    const definition = pdfDefinition({ ...book, publication: {
      ...DEFAULT_PUBLICATION, copyright: "My rights", epigraph: "A thought",
      acknowledgements: "Thanks",
    } });
    const content = definition.content;
    expect(content).toMatchObject([
      { stack: [{ text: "The Lantern" }, { text: "A. Writer" }] },
      { stack: [{ text: "Copyright" }, {}], pageBreak: "before" },
      { stack: [{ text: "Epigraph" }, {}], pageBreak: "before" },
      { text: "Part One", pageBreak: "before" },
      { text: "Opening", pageBreak: "before" },
      { text: [{ text: "A beginning." }] },
      { stack: [{ text: "Acknowledgements" }, {}], pageBreak: "before" },
    ]);
    if (typeof definition.footer !== "function" || typeof definition.header !== "function") throw new Error("Missing running furniture");
    const size = { width: 432, height: 648, orientation: "portrait" as const };
    expect(definition.footer(1, 7, size)).toBe("");
    expect(definition.footer(2, 7, size)).toMatchObject({ text: "1" });
    expect(definition.footer(7, 7, size)).toMatchObject({ text: "6" });
    expect(definition.header(1, 7, size)).toBe("");
    expect(definition.header(2, 7, size)).toMatchObject({ text: "The Lantern", alignment: "left" });
    expect(definition.header(3, 7, size)).toMatchObject({ text: "A. Writer", alignment: "right" });
  });

  it("renders custom title matter and leaves the ordinary reading PDF unchanged", () => {
    expect(pdfDefinition(book)).toMatchObject({ pageSize: "LETTER", pageMargins: [72, 54, 72, 60] });
    expect(pdfDefinition(book).header).toBeUndefined();
    const print = pdfDefinition({ ...book, publication: { ...DEFAULT_PUBLICATION, title_page: "Custom edition" } });
    expect(print.content).toMatchObject([{ stack: [{ text: [{ text: "Custom edition" }] }] }, {}, {}, {}]);
  });
});

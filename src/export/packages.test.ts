import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { buildDocx } from "./docx";
import { buildEpub } from "./epub";
import { markdownZip } from "./index";
import { parseChapter, type Book } from "./model";

const book: Book = {
  id: "novel",
  title: "The Lantern",
  author: "A. Writer",
  words: 4,
  chapters: [{
    title: "Opening",
    blocks: [{ kind: "para", runs: [{ text: "A beginning." }] }],
  }],
};

describe("export packages", () => {
  it("keeps underline and strikethrough in Word and EPUB", () => {
    const formatted = { ...book, chapters: [parseChapter("Opening", "<u>~~A beginning.~~</u>")] };
    const docx = strFromU8(unzipSync(buildDocx(formatted))["word/document.xml"]);
    expect(docx).toContain('<w:u w:val="single"/>');
    expect(docx).toContain("<w:strike/>");
    const epub = strFromU8(unzipSync(buildEpub(formatted))["OEBPS/chapter-001.xhtml"]);
    expect(epub).toContain("<u><del>A beginning.</del></u>");
  });

  it("creates a Markdown ZIP containing the whole book and chapter", () => {
    const zip = unzipSync(markdownZip("The Lantern", [{ title: "Opening", content: "A beginning." }]));
    const names = Object.keys(zip);
    expect(names.some((name) => name.endsWith("/The Lantern.md"))).toBe(true);
    expect(names.some((name) => name.endsWith("/chapters/01 Opening.md"))).toBe(true);
    const whole = names.find((name) => name.endsWith("/The Lantern.md"))!;
    expect(strFromU8(zip[whole])).toContain("# The Lantern");
  });

  it("creates a valid DOCX package with document XML", () => {
    const zip = unzipSync(buildDocx(book));
    expect(zip["[Content_Types].xml"]).toBeDefined();
    expect(zip["word/document.xml"]).toBeDefined();
    expect(strFromU8(zip["word/document.xml"])).toContain("The Lantern");
  });

  it("creates an EPUB package with container, title, and chapter files", () => {
    const zip = unzipSync(buildEpub(book));
    expect(strFromU8(zip["mimetype"])).toBe("application/epub+zip");
    expect(zip["META-INF/container.xml"]).toBeDefined();
    expect(strFromU8(zip["OEBPS/title.xhtml"])).toContain("The Lantern");
    expect(strFromU8(zip["OEBPS/chapter-001.xhtml"])).toContain("A beginning.");
  });
});

import { strToU8, zipSync } from "fflate";
import { marked } from "marked";
import { describe, expect, it } from "vitest";
import { planFor, readImportFile } from ".";
import { parseDocx } from "./docx";
import { parseXml, textOf } from "./xml";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="${W}">
  <w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/></w:style>
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/></w:style>
  <w:style w:type="paragraph" w:styleId="ChapterHead"><w:name w:val="Chapter Head"/><w:basedOn w:val="Heading2"/></w:style>
  <w:style w:type="paragraph" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
</w:styles>`;

/** A minimal .docx: the body XML, with optional styles, footnotes and core properties. */
function docx(body: string, extra: { styles?: string; footnotes?: string; core?: string; prefix?: string } = {}): Uint8Array {
  const p = extra.prefix ?? "w";
  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(`<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`),
    "word/document.xml": strToU8(`<?xml version="1.0" encoding="UTF-8"?><${p}:document xmlns:${p}="${W}"><${p}:body>${body}</${p}:body></${p}:document>`),
    "word/styles.xml": strToU8(extra.styles ?? STYLES),
  };
  if (extra.footnotes) files["word/footnotes.xml"] = strToU8(extra.footnotes);
  if (extra.core) files["docProps/core.xml"] = strToU8(extra.core);
  return zipSync(files);
}
const para = (text: string, style?: string, runProps = "") =>
  `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ""}<w:r>${runProps ? `<w:rPr>${runProps}</w:rPr>` : ""}<w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const runs = (...parts: Array<[string, string?]>) =>
  `<w:p>${parts.map(([text, props]) => `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ""}<w:t xml:space="preserve">${text}</w:t></w:r>`).join("")}</w:p>`;
const chapters = (data: Uint8Array) => planFor(parseDocx(data, "Book.docx")).acts.flatMap((a) => a.chapters);
const rendered = (markdown: string) => (marked.parse(markdown, { async: false }) as string)
  .replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;/g, "'").trim();

describe("reading Word XML", () => {
  it("reads elements by local name, attributes, entities and CDATA", () => {
    const root = parseXml(`<?xml version="1.0"?><!-- c --><a:x a:k="1 &amp; 2"><a:y>caf&#233; &lt;b&gt;</a:y><z/><![CDATA[<raw>]]></a:x>`);
    const x = root.children[0] as Exclude<typeof root.children[0], string>;
    expect(x.name).toBe("x");
    expect(x.attrs.k).toBe("1 & 2");
    expect(textOf(x)).toBe("café <b><raw>");
  });
});

describe("Word import", () => {
  it("finds headings by style, by based-on style and by outline level, and the title", () => {
    const body = [
      para("The Lamplighter", "Title"),
      para("Part One", "Heading1"),
      para("Arrival", "Heading2"), para("She came."),
      para("Departure", "ChapterHead"), para("She left."),
      `<w:p><w:pPr><w:outlineLvl w:val="1"/></w:pPr><w:r><w:t>Return</w:t></w:r></w:p>`, para("Back."),
    ].join("");
    const parsed = parseDocx(docx(body), "draft.docx");
    expect(parsed.title).toBe("The Lamplighter");
    const plan = planFor(parsed);
    expect(plan.acts.map((a) => [a.title, a.chapters.map((c) => c.title)])).toEqual([["Part One", ["Arrival", "Departure", "Return"]]]);
    expect(plan.acts[0].chapters.map((c) => c.content)).toEqual(["She came.", "She left.", "Back."]);
  });

  it("prefers the title in the file's properties, then the file name", () => {
    const core = `<cp:coreProperties xmlns:cp="x" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Lamp Light</dc:title></cp:coreProperties>`;
    expect(parseDocx(docx(para("Hi")), "x.docx").title).toBe("x");
    expect(parseDocx(docx(para("Hi"), { core }), "x.docx").title).toBe("Lamp Light");
  });

  it("merges italic and bold across runs and keeps markers off whitespace", () => {
    const [chapter] = chapters(docx(runs(
      ["She said "], ["one", "<w:i/>"], [" ", "<w:i/>"], ["two", "<w:i/>"], [" and ", ""], ["loud ", "<w:b/>"],
      ["both", "<w:b/><w:i/>"], [".", ""], [" Not ", "<w:i w:val=\"0\"/>"], ["this", "<w:i w:val=\"false\"/>"],
    )));
    expect(chapter.content).toBe("She said *one two* and **loud** ***both***. Not this");
    expect(rendered(chapter.content)).toBe("She said one two and loud both. Not this");
  });

  it("escapes characters typed in Word so they read as typed", () => {
    const [chapter] = chapters(docx(para("2 * 3 = 6 and [[not a link]] &lt;b&gt;") + para("# not a heading") + para("1. not a list")));
    expect(rendered(chapter.content)).toBe("2 * 3 = 6 and [[not a link]] <b>\n# not a heading\n1. not a list");
  });

  it("makes page and section breaks page blocks, and a plain break a hard line break", () => {
    const body = [
      para("One"),
      `<w:p><w:r><w:t>Line one</w:t><w:br/><w:t>line two</w:t></w:r></w:p>`,
      `<w:p><w:r><w:t>Before</w:t><w:br w:type="page"/><w:t>After</w:t></w:r></w:p>`,
      `<w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:r><w:t>Next page</w:t></w:r></w:p>`,
      `<w:p><w:pPr><w:sectPr/></w:pPr><w:r><w:t>End of section</w:t></w:r></w:p>`, para("New section"),
    ].join("");
    const parsed = parseDocx(docx(body), "x.docx");
    expect(parsed.blocks.map((b) => b.kind)).toEqual(["paragraph", "paragraph", "paragraph", "page", "paragraph", "page", "paragraph", "paragraph", "page", "paragraph"]);
    expect(parsed.blocks[1]).toEqual({ kind: "paragraph", markdown: "Line one  \nline two" });
    const plan = planFor(parsed, { kind: "page-breaks" });
    expect(plan.acts[0].chapters.map((c) => c.title)).toEqual(["One", "After", "Next page", "New section"]);
    // Inside a chapter split by headings, a page break is a scene break.
    expect(planFor(parsed, { kind: "none" }).acts[0].chapters[0].content).toContain("Before\n\n***\n\nAfter");
  });

  it("keeps tracked insertions, drops deletions, and says so", () => {
    const body = `<w:p><w:r><w:t xml:space="preserve">She </w:t></w:r><w:del><w:r><w:delText>never </w:delText></w:r></w:del><w:ins><w:r><w:t>always</w:t></w:r></w:ins><w:r><w:t xml:space="preserve"> came.</w:t></w:r></w:p>`;
    const parsed = parseDocx(docx(body), "x.docx");
    expect(planFor(parsed).acts[0].chapters[0].content).toBe("She always came.");
    expect(parsed.warnings).toEqual([{ kind: "tracked-change", where: "Before the first heading", count: 2 }]);
  });

  it("warns about images, tables and footnotes, keeping footnote text, and keeps field results", () => {
    const footnotes = `<w:footnotes xmlns:w="${W}"><w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:t>---</w:t></w:r></w:p></w:footnote><w:footnote w:id="1"><w:p><w:r><w:t>A note on lamps.</w:t></w:r></w:p></w:footnote></w:footnotes>`;
    const body = [
      para("Chapter One", "Heading1"),
      `<w:p><w:r><w:t>Text</w:t></w:r><w:r><w:footnoteReference w:id="1"/></w:r><w:r><w:drawing><wp:inline xmlns:wp="x"/></w:drawing></w:r></w:p>`,
      `<w:tbl><w:tr><w:tc>${para("Cell one")}</w:tc><w:tc>${para("Cell two")}</w:tc></w:tr></w:tbl>`,
      `<w:p><w:r><w:t xml:space="preserve">Page </w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>7</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>`,
      `<w:p><w:r><w:drawing><w:txbxContent>${para("Boxed")}</w:txbxContent></w:drawing></w:r></w:p>`,
    ].join("");
    const parsed = parseDocx(docx(body, { footnotes }), "x.docx");
    expect(planFor(parsed, { kind: "heading", level: 1 }).acts[0].chapters[0].content).toBe("Text\n\nCell one\n\nCell two\n\nPage 7");
    expect(parsed.warnings).toEqual([
      { kind: "footnote", where: "Chapter One", count: 1, detail: "1. A note on lamps." },
      { kind: "image", where: "Chapter One", count: 1 },
      { kind: "table", where: "Chapter One", count: 1 },
      { kind: "unknown", where: "Chapter One", count: 1, detail: "A text box wasn't imported." },
    ]);
  });

  it("turns a centred scene-break paragraph into ***", () => {
    const body = para("One.") + `<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t>* * *</w:t></w:r></w:p>` + para("Two.");
    expect(chapters(docx(body))[0].content).toBe("One.\n\n***\n\nTwo.");
  });

  it("reads Google Docs and LibreOffice files, whose XML differs", () => {
    // Google Docs: ids like "Heading1" named "heading 1", w:val="1" on run properties, empty spacing paragraphs.
    const google = [
      para("One", "Heading1"), `<w:p><w:pPr><w:spacing w:after="200"/></w:pPr></w:p>`,
      runs(["Quiet ", ""], ["night", "<w:i w:val=\"1\"/><w:iCs w:val=\"1\"/>"]),
      para("Two", "Heading1"), para("Dawn."),
    ].join("");
    expect(chapters(docx(google)).map((c) => [c.title, c.content])).toEqual([["One", "Quiet *night*"], ["Two", "Dawn."]]);
    // LibreOffice: another namespace prefix, pretty-printed XML and its own style ids.
    const libreStyles = `<ns0:styles xmlns:ns0="${W}"><ns0:style ns0:styleId="Heading_20_1"><ns0:name ns0:val="Heading 1"/></ns0:style></ns0:styles>`;
    const libre = `
      <ns0:p>
        <ns0:pPr><ns0:pStyle ns0:val="Heading_20_1"/></ns0:pPr>
        <ns0:r><ns0:t>One</ns0:t></ns0:r>
      </ns0:p>
      <ns0:p>
        <ns0:r><ns0:rPr><ns0:b/></ns0:rPr><ns0:t>Bold</ns0:t></ns0:r>
        <ns0:r><ns0:t xml:space="preserve"> start.</ns0:t></ns0:r>
      </ns0:p>
      <ns0:p><ns0:pPr><ns0:pStyle ns0:val="Heading_20_1"/></ns0:pPr><ns0:r><ns0:t>Two</ns0:t></ns0:r></ns0:p>
      <ns0:p><ns0:r><ns0:t>End.</ns0:t></ns0:r></ns0:p>`;
    expect(chapters(docx(libre, { styles: libreStyles, prefix: "ns0" })).map((c) => [c.title, c.content]))
      .toEqual([["One", "**Bold** start."], ["Two", "End."]]);
  });

  it("explains a Word file it can't read", () => {
    expect(() => readImportFile("broken.docx", strToU8("nope"))).toThrow(/couldn't be read/);
    expect(() => readImportFile("empty.docx", zipSync({ "x.txt": strToU8("x") }))).toThrow(/couldn't be read/);
  });
});

describe("Word import of Lantern's own export", () => {
  it("comes back with its acts, chapters, scene breaks and formatting", async () => {
    const { buildDocx } = await import("../export/docx");
    const { parseChapter } = await import("../export/model");
    const chaptersIn = [
      { title: "Prologue", text: "It began *quietly*." },
      { title: "Arrival", text: "The **boat** came in.\n\n***\n\nMara waited.", part: "Act One" },
      { title: "Harbour", text: "Lights." },
    ];
    const book = { id: "b", title: "The Lamplighter", author: "Jo Writer", words: 9,
      chapters: chaptersIn.map((c) => ({ ...parseChapter(c.title, c.text), part: c.part })) };
    const parsed = parseDocx(buildDocx(book), "The Lamplighter.docx");
    const plan = planFor(parsed);
    expect(plan.title).toBe("The Lamplighter");
    expect(plan.acts.map((a) => [a.title, a.chapters.map((c) => c.title)])).toEqual([
      ["", ["Prologue"]], ["Act One", ["Arrival", "Harbour"]],
    ]);
    expect(plan.acts[1].chapters[0].content).toBe("The **boat** came in.\n\n***\n\nMara waited.");
    expect(plan.acts[0].chapters[0].content).toBe("It began *quietly*.");
  });
});

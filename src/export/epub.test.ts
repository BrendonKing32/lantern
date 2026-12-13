import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { DEFAULT_PUBLICATION } from "../../shared/types";
import { buildEpub } from "./epub";
import { parseChapter, type Book } from "./model";

const book: Book = {
  id: "novel", title: 'A <Book> & "Story"', author: "A & Writer", words: 2,
  chapters: [{ ...parseChapter("Opening", "**My words**.\r\n\n***\n\nUnchanged."), part: "Part One" }],
};

describe("publication EPUB", () => {
  it.each(["image/png", "image/jpeg"] as const)("packages ordered matter, metadata and only the selected %s cover", (type) => {
    const publication = {
      ...DEFAULT_PUBLICATION, copyright: "My rights", dedication: "For you",
      epigraph: "*A thought*", acknowledgements: "Thanks", about_author: "My life",
      series: 'Series <&">', language: "fr-CA", cover_id: "cover",
    };
    const bytes = new Uint8Array([1, 2, 3]);
    const original = structuredClone(book.chapters);
    const files = unzipSync(buildEpub({ ...book, publication, cover: { bytes, type } }));
    const opf = strFromU8(files["OEBPS/content.opf"]);
    const spine = opf.split("<spine>")[1];
    const ids = [...spine.matchAll(/idref="([^"]+)"/g)].map((m) => m[1]);
    expect(ids).toEqual(["coverpage", "title", "matter-copyright", "matter-dedication", "matter-epigraph",
      "nav", "part001", "ch001", "matter-acknowledgements", "matter-about_author"]);
    expect(opf).toContain('properties="cover-image"');
    expect(opf).toContain(`<dc:language>fr-CA</dc:language>`);
    expect(opf).toContain('xml:lang="fr-CA"');
    expect(opf).toContain('Series &lt;&amp;&quot;&gt;');
    expect(opf).toContain('property="collection-type">series</meta>');
    expect(opf).toContain("A &amp; Writer");
    expect(strFromU8(files["OEBPS/title.xhtml"])).toContain("A &lt;Book&gt; &amp; &quot;Story&quot;");
    expect(strFromU8(files["OEBPS/matter-epigraph.xhtml"])).toContain("<em>A thought</em>");
    expect(files[`OEBPS/cover.${type === "image/png" ? "png" : "jpg"}`]).toEqual(bytes);
    const nav = strFromU8(files["OEBPS/nav.xhtml"]);
    expect(nav.indexOf("Copyright")).toBeLessThan(nav.indexOf("Part One"));
    expect(nav.indexOf("Opening")).toBeLessThan(nav.indexOf("Acknowledgements"));
    expect(Object.keys(files).filter((name) => /\.(png|jpg)$/.test(name))).toHaveLength(1);
    expect(book.chapters).toEqual(original);
  });

  it("renders a custom title page without adding the generated title or empty matter", () => {
    const files = unzipSync(buildEpub({ ...book, publication: { ...DEFAULT_PUBLICATION, title_page: "# My edition\n\nBy me" } }));
    const title = strFromU8(files["OEBPS/title.xhtml"]);
    expect(title).toContain("<h2>My edition</h2>");
    expect(title).toContain("By me");
    expect(title).not.toContain("<h1>");
    expect(Object.keys(files).some((name) => name.includes("matter-"))).toBe(false);
  });

  it("does not publish a supplied private image for ordinary exports and refuses a missing selected cover", () => {
    const files = unzipSync(buildEpub({ ...book, cover: { type: "image/png", bytes: new Uint8Array([1]) } }));
    expect(Object.keys(files).some((name) => name.includes("cover"))).toBe(false);
    const unselected = unzipSync(buildEpub({ ...book, publication: DEFAULT_PUBLICATION,
      cover: { type: "image/png", bytes: new Uint8Array([1]) } }));
    expect(Object.keys(unselected).some((name) => name.includes("cover"))).toBe(false);
    expect(() => buildEpub({ ...book, publication: { ...DEFAULT_PUBLICATION, cover_id: "missing" } })).toThrow("cover is missing");
  });

  it("escapes language attributes even for a direct caller", () => {
    const files = unzipSync(buildEpub({ ...book, publication: { ...DEFAULT_PUBLICATION, language: 'en" bad' } }));
    expect(strFromU8(files["OEBPS/title.xhtml"])).toContain('lang="en&quot; bad"');
    expect(strFromU8(files["OEBPS/content.opf"])).toContain('xml:lang="en&quot; bad"');
  });
});

import pdfMake from "pdfmake/build/pdfmake";
import type { Content, TDocumentDefinitions } from "pdfmake/interfaces";
import { parseChapter, type Block, type Book, type Run } from "./model";
import { PRINT_TRIMS } from "../../shared/types";
import { publicationPages } from "./publication";

// The embedded fonts are as large as pdfmake itself, so they load as a chunk
// of their own to keep each under Vite's chunk-size warning. Both are only
// fetched when someone exports a PDF; a failed font load is retried next time.
let fontsReady: Promise<void> | undefined;
function loadFonts(): Promise<void> {
  fontsReady ??= import("pdfmake/build/vfs_fonts")
    .then(({ default: vfs }) => pdfMake.addVirtualFileSystem(vfs))
    .catch((err: unknown) => {
      fontsReady = undefined;
      throw err;
    });
  return fontsReady;
}

function run(r: Run): Content {
  return {
    text: r.br ? "\n" : r.text,
    ...(r.bold ? { bold: true } : {}),
    ...(r.italic ? { italics: true } : {}),
    ...(r.strike || r.underline ? {
      decoration: [
        ...(r.strike ? ["lineThrough" as const] : []),
        ...(r.underline ? ["underline" as const] : []),
      ],
    } : {}),
  };
}

const runs = (items: Run[]): Content[] => items.map(run);

function paragraph(block: Block): Content {
  if (block.kind === "break") {
    return { text: "*", style: "sceneBreak" };
  }
  if (block.kind === "heading") {
    return {
      text: runs(block.runs),
      style: block.level <= 1 ? "subheading" : "subheading2",
      outline: true,
    };
  }
  return {
    text: runs(block.runs),
    style: block.style === "quote" ? "quote" : block.style === "code" ? "code" : block.style === "item" ? "item" : "body",
  };
}

export function pdfDefinition(book: Book): TDocumentDefinitions {
  const publication = book.publication;
  const trim = publication ? PRINT_TRIMS.find((t) => t.id === publication.trim) : undefined;
  if (publication && !trim) throw new Error("Choose a listed print trim size before exporting.");
  const matter = publication ? publicationPages(publication) : { front: [], back: [] };
  const customTitle = publication?.title_page.trim()
    ? parseChapter("Title page", publication.title_page).blocks.map(paragraph) : null;
  const content: Content[] = [
    {
      stack: customTitle ?? [
        { text: book.title, style: "title" },
        ...(book.author ? [{ text: book.author, style: "byline" }] : []),
      ],
      alignment: "center",
      margin: [0, publication ? 90 : 170, 0, 0],
      ...(!publication && book.chapters.length ? { pageBreak: "after" as const } : {}),
    },
  ];

  const addMatter = (pages: typeof matter.front) => {
    for (const page of pages) {
      content.push({
        stack: [{ text: page.title, style: "chapter", outline: true }, ...page.blocks.map(paragraph)],
        pageBreak: "before",
      });
    }
  };
  addMatter(matter.front);
  book.chapters.forEach((chapter, i) => {
    // An act's title gets a page of its own before its first chapter.
    if (chapter.part) {
      content.push({
        text: chapter.part,
        style: "part",
        ...(i || publication ? { pageBreak: "before" as const } : {}),
        outline: true,
      });
    }
    content.push({
      text: chapter.title,
      style: "chapter",
      ...(i || chapter.part || publication ? { pageBreak: "before" as const } : {}),
      outline: true,
    });
    content.push(...chapter.blocks.map(paragraph));
  });
  addMatter(matter.back);

  return {
    pageSize: trim ? { width: trim.width, height: trim.height } : "LETTER",
    pageMargins: publication ? [54, 54, 54, 54] : [72, 54, 72, 60],
    info: { title: book.title, author: book.author, creator: "Lantern" },
    defaultStyle: { font: "Roboto", fontSize: publication ? 10 : 11, lineHeight: publication ? 1.25 : 1.4 },
    styles: {
      title: { fontSize: 26, bold: true, lineHeight: 1.2 },
      byline: { fontSize: 13, margin: [0, 18, 0, 0] },
      part: { fontSize: 22, alignment: "center", margin: [0, publication ? 100 : 200, 0, 0] },
      chapter: { fontSize: 18, alignment: "center", margin: [0, publication ? 64 : 132, 0, 28] },
      subheading: { fontSize: 14, bold: true, alignment: "center", margin: [0, 24, 0, 14] },
      subheading2: { fontSize: 12, italics: true, alignment: "center", margin: [0, 20, 0, 12] },
      body: { alignment: "justify", margin: [0, 0, 0, 12] },
      quote: { italics: true, margin: [24, 0, 24, 12] },
      item: { margin: [18, 0, 0, 8] },
      code: { fontSize: 10, margin: [18, 0, 0, 8] },
      sceneBreak: { alignment: "center", margin: [0, 16, 0, 16] },
    },
    ...(publication ? {
      header: (currentPage: number): Content =>
        currentPage === 1 ? "" : {
          text: currentPage % 2 === 0 ? book.title : book.author || book.title,
          alignment: currentPage % 2 === 0 ? "left" : "right",
          fontSize: 8, margin: [54, 20, 54, 0],
        },
    } : {}),
    footer: (currentPage) =>
      currentPage === 1 ? "" : { text: String(currentPage - 1), alignment: "center", fontSize: 9, margin: [0, 0, 0, 24] },
    content,
  };
}

export async function buildPdf(book: Book): Promise<Blob> {
  await loadFonts();
  return pdfMake.createPdf(pdfDefinition(book)).getBlob();
}

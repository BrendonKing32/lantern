// Builds an export file in the browser from what's on this device and the
// server: unsaved drafts win over the last saved text, so the file matches
// what's on screen. Loaded on demand, so the libraries stay out of the main
// bundle.

import { strToU8, zipSync, type Zippable } from "fflate";
import { drafts } from "../local";
import { loadChapter } from "../sync";
import { api } from "../api";
import { countWords } from "../../shared/wordcount";
import type { Milestone, ProjectDetail, Publication } from "../../shared/types";
import { buildDocx } from "./docx";
import { buildEpub } from "./epub";
import { markdownBookFiles } from "../../shared/bookFiles";
import { parseChapter, partTitles, slug, type Book } from "./model";
import { sheetBook, sheetMarkdown, type Sheet } from "./styleSheet";

export type ExportFormat = "docx" | "epub" | "pdf" | "md";

export const FORMATS: Record<ExportFormat, { label: string; ext: string; type: string }> = {
  docx: { label: "Word", ext: "docx", type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
  epub: { label: "EPUB", ext: "epub", type: "application/epub+zip" },
  pdf: { label: "PDF", ext: "pdf", type: "application/pdf" },
  md: { label: "Markdown", ext: "zip", type: "application/zip" },
};

export interface ChapterText {
  title: string;
  /** The act title, on the first chapter of each act. */
  part?: string;
  content: string;
}

export async function chapterTexts(detail: ProjectDetail): Promise<ChapterText[]> {
  const out: ChapterText[] = [];
  // Novels saved on this device before acts existed have none.
  const parts = partTitles(detail.chapters, detail.acts ?? []);
  for (const [i, c] of detail.chapters.entries()) {
    const part = parts[i];
    const draft = await drafts.read(c.id);
    if (draft) {
      out.push({ title: c.title, part, content: draft.content });
      continue;
    }
    try {
      out.push({ title: c.title, part, content: (await loadChapter(c.id)).data.content });
    } catch {
      throw new Error(`“${c.title}” isn't on this device yet. Connect to the internet and try again.`);
    }
  }
  return out;
}

export async function milestoneTexts(milestone: Milestone): Promise<ChapterText[]> {
  const rows = await api.milestoneChapters(milestone.id);
  const out: ChapterText[] = [];
  for (const [i, row] of rows.entries()) {
    const chapter = await api.milestoneChapter(milestone.id, row.chapter_id);
    out.push({
      title: row.title,
      part: row.act_title && (i === 0 || rows[i - 1].act_title !== row.act_title) ? row.act_title : undefined,
      content: chapter.content,
    });
  }
  return out;
}

export function markdownZip(title: string, texts: ChapterText[]): Uint8Array {
  const files: Zippable = {};
  for (const [path, text] of Object.entries(markdownBookFiles(title, texts).files)) files[path] = strToU8(text);
  return zipSync(files);
}

export async function exportBook(detail: ProjectDetail, format: ExportFormat, author: string, texts: ChapterText[], milestoneName?: string, publication?: Publication) {
  if (publication && (milestoneName || (format !== "epub" && format !== "pdf"))) {
    throw new Error("Publication pages are available only for the current novel's EPUB or PDF.");
  }
  const title = detail.project.title;
  const { ext, type } = FORMATS[format];
  let blob: Blob;
  if (format === "md") {
    blob = new Blob([markdownZip(title, texts) as BlobPart], { type });
  } else {
    const book: Book = {
      id: detail.project.id,
      title,
      author: (publication?.author ?? author).trim(),
      words: texts.reduce((n, t) => n + countWords(t.content), 0),
      chapters: texts.map((t) => ({ ...parseChapter(t.title, t.content), part: t.part })),
      publication,
    };
    if (format === "epub" && publication?.cover_id) book.cover = await api.publicationCover(publication.cover_id);
    if (format === "pdf") {
      const { buildPdf } = await import("./pdf");
      blob = await buildPdf(book);
    } else {
      const bytes = format === "docx" ? buildDocx(book) : buildEpub(book);
      blob = new Blob([bytes as BlobPart], { type });
    }
  }
  download(blob, `${slug(title)}${milestoneName ? ` – ${slug(milestoneName)}` : ""}.${ext}`);
}

/** A submission's sample as a manuscript-format Word file, title page included. */
export function exportSampleDocx(
  projectId: string,
  novelTitle: string,
  author: string,
  sample: { chapters: { title: string; part?: string; content: string }[]; words: number },
  sampleName: string,
) {
  const book: Book = {
    id: projectId,
    title: novelTitle,
    author: author.trim(),
    words: sample.words,
    chapters: sample.chapters.map((c) => ({ ...parseChapter(c.title, c.content), part: c.part })),
  };
  download(new Blob([buildDocx(book) as BlobPart], { type: FORMATS.docx.type }), `${slug(novelTitle)} – ${slug(sampleName)}.docx`);
}

/** A synopsis or other letter as a Word file: one section with the letter's name, no title page. */
export function exportLetter(novelTitle: string, letterName: string, author: string, markdown: string) {
  const book: Book = {
    id: letterName,
    title: novelTitle,
    author: author.trim(),
    words: countWords(markdown),
    chapters: [parseChapter(letterName, markdown)],
    titlePage: false,
  };
  download(new Blob([buildDocx(book) as BlobPart], { type: FORMATS.docx.type }), `${slug(novelTitle)} – ${slug(letterName)}.docx`);
}

/** A style sheet, as a Word or Markdown file. */
export function exportStyleSheet(novelTitle: string, sheet: Sheet, format: "docx" | "md") {
  const blob = format === "docx"
    ? new Blob([buildDocx(sheetBook(sheet)) as BlobPart], { type: FORMATS.docx.type })
    : new Blob([sheetMarkdown(sheet)], { type: "text/markdown;charset=utf-8" });
  download(blob, `${slug(novelTitle)} – Style sheet.${format}`);
}

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

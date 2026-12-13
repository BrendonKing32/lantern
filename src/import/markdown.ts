import { strFromU8, unzipSync } from "fflate";
import type { ImportAct } from "./plan";
import { plainTitle, titleFromName, type Block, type ParsedFile } from "./split";
import { readBackup } from "./restore";
import { MAX_ZIP_EXPANSION_BYTES, ZIP_SIZE_ERROR } from "../../shared/restore";
import { ImportFileError } from "./index";

const HEADING = /^(#{1,3})[ \t]+(.+?)[ \t#]*$/;

/**
 * Read a Markdown file into blocks. Text is kept as written: only `#`, `##` and `###` lines become
 * headings, and paragraphs are the text between blank lines. A lone `#` stays a scene break.
 */
export function parseMarkdown(source: string, fileName: string): Extract<ParsedFile, { kind: "blocks" }> {
  const text = source.replace(/\r\n?/g, "\n").replace(/^﻿/, "");
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  let fenced = false;
  const flush = () => {
    if (paragraph.length) blocks.push({ kind: "paragraph", markdown: paragraph.join("\n") });
    paragraph = [];
  };
  for (const line of text.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    const heading = fenced ? null : HEADING.exec(line);
    if (heading) {
      flush();
      blocks.push({ kind: "heading", level: heading[1].length, text: heading[2] });
    } else if (!fenced && !line.trim()) {
      flush();
    } else {
      paragraph.push(line);
    }
  }
  flush();
  // A single top-level heading at the very start is the book's title, not a chapter or act.
  let title = titleFromName(fileName);
  const topLevel = blocks.filter((b) => b.kind === "heading" && b.level === 1);
  if (blocks[0]?.kind === "heading" && blocks[0].level === 1 && topLevel.length === 1) {
    title = plainTitle(blocks[0].text);
    blocks.shift();
  }
  return { kind: "blocks", title, blocks, warnings: [] };
}

const MD_FILE = /\.(md|markdown|txt)$/i;

/** Headings in Lantern's whole-book file, which keep the exact titles that file names lose. */
function wholeBookTitles(text: string, hasParts: boolean): { title: string; parts: string[]; chapters: string[] } | null {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const title = lines[0]?.match(/^# (.+)$/)?.[1];
  if (!title) return null;
  const partMark = hasParts ? "## " : null;
  const chapterMark = hasParts ? "### " : "## ";
  const parts: string[] = [];
  const chapters: string[] = [];
  for (const line of lines.slice(1)) {
    if (line.startsWith(chapterMark)) chapters.push(line.slice(chapterMark.length));
    else if (partMark && line.startsWith(partMark)) parts.push(line.slice(partMark.length));
  }
  return { title, parts, chapters };
}

/** One novel in Lantern's layout: its title, acts and chapters, with the exact titles when it can. */
function lanternNovel(book: string, lantern: string[], names: string[], read: (name: string) => string) {
  const number = /^\d+\s+/;
  const hasParts = lantern.some((name) => name.split("/").length > 3);
  const whole = names.includes(`${book}/${book}.md`) ? wholeBookTitles(read(`${book}/${book}.md`), hasParts) : null;
  const exact = whole && whole.chapters.length === lantern.length ? whole : null;
  const acts: ImportAct[] = [];
  let folder: string | null = null;
  lantern.forEach((name, i) => {
    const path = name.split("/");
    const part = path.length > 3 ? path[2] : "";
    if (!acts.length || part !== folder) {
      folder = part;
      const partTitle = part ? (exact?.parts[acts.filter((a) => a.title).length] ?? part.replace(number, "")) : "";
      acts.push({ title: partTitle, chapters: [] });
    }
    const fileTitle = path[path.length - 1].replace(/\.md$/, "").replace(number, "");
    acts[acts.length - 1].chapters.push({ title: exact?.chapters[i] ?? fileTitle, content: read(name).replace(/\n+$/, "") });
  });
  return { title: exact?.title ?? book, acts };
}

/**
 * Read a .zip of Markdown files. Lantern's own export (`<book>/chapters/[NN part/]NN title.md`
 * plus `<book>/<book>.md`) comes back with its acts and exact titles; a zip from Download
 * everything holds one such folder per novel. Any other zip gives one chapter per Markdown or
 * text file, in name order.
 */
export function parseMarkdownZip(data: Uint8Array, fileName: string): ParsedFile {
  let expanded = 0;
  const files = unzipSync(data, { filter: (file) => {
    expanded += file.originalSize;
    if (expanded > MAX_ZIP_EXPANSION_BYTES) throw new ImportFileError(ZIP_SIZE_ERROR);
    return true;
  } });
  const names = Object.keys(files).filter((name) => !name.endsWith("/") && !/(^|\/)(__MACOSX|\.)/.test(name)).sort();
  const lantern = names.filter((name) => /^[^/]+\/chapters\/.+\.md$/.test(name));
  const read = (name: string) => strFromU8(files[name]).replace(/\r\n?/g, "\n").replace(/^\uFEFF/, "");
  const number = /^\d+\s+/;
  const manifests = Object.keys(files).filter((name) => /(^|\/)lantern\.json$/.test(name));
  if (manifests.length) {
    const novels: NonNullable<Extract<ParsedFile, { kind: "split" }>["novels"]> = manifests.map((name) => {
      try { return readBackup(files, name); } catch (e) {
        return {
          title: name.split("/").slice(-2, -1)[0] ?? titleFromName(fileName),
          acts: [], error: e instanceof Error ? e.message : "The backup couldn't be read. Download it again.",
        };
      }
    });
    const first = novels.find((novel) => !novel.error);
    if (!first) throw new ImportFileError(novels[0].error);
    return { kind: "split", ...first, warnings: first.warnings ?? [], novels };
  }
  if (lantern.length) {
    // Novels in the order the zip lists them (the shelf's), not by name.
    const inLayout = new Set(lantern);
    const books = [...new Set(Object.keys(files).filter((name) => inLayout.has(name)).map((name) => name.split("/")[0]))];
    const novels = books.map((book) => lanternNovel(book, lantern.filter((name) => name.startsWith(`${book}/`)), names, read));
    return { kind: "split", ...novels[0], warnings: [], ...(novels.length > 1 ? { novels } : {}) };
  }
  const chapters = names.filter((name) => MD_FILE.test(name)).map((name) => ({
    title: titleFromName(name).replace(number, ""),
    content: read(name).replace(/\n+$/, ""),
  }));
  return { kind: "split", title: titleFromName(fileName), acts: [{ title: "", chapters }], warnings: [] };
}

import { escapeMarkdown, isSceneBreak, titleFromName, type Block, type ParsedFile } from "./split";

/**
 * Read plain text. Paragraphs are separated by blank lines, or by single newlines when the file
 * has no blank lines. A form feed is a page break. Text is escaped so it shows exactly as typed,
 * and scene-break lines become breaks. Chapters come only from "Chapter …" lines or page breaks.
 */
export function parseText(source: string, fileName: string): Extract<ParsedFile, { kind: "blocks" }> {
  const text = source.replace(/\r\n?/g, "\n").replace(/^﻿/, "");
  const blankLines = /\n[ \t]*\n/.test(text);
  const blocks: Block[] = [];
  text.split("\f").forEach((page, i) => {
    if (i > 0) blocks.push({ kind: "page" });
    const paragraphs = blankLines ? page.split(/\n[ \t]*\n/) : page.split("\n");
    for (const raw of paragraphs) {
      const paragraph = raw.replace(/^\n+|\n+$/g, "");
      if (!paragraph.trim()) continue;
      blocks.push(isSceneBreak(paragraph) ? { kind: "break" } : { kind: "paragraph", markdown: escapeMarkdown(paragraph) });
    }
  });
  return { kind: "blocks", title: titleFromName(fileName), blocks, warnings: [] };
}

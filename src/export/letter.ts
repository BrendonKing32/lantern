import { countWords } from "../../shared/wordcount";
import { buildDocx } from "./docx";
import { parseChapter, plain, type Block, type Book } from "./model";

const escapeHtml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function renderRuns(block: Extract<Block, { kind: "para" | "heading" }>["runs"]): string {
  return block.map((run) => {
    let text = escapeHtml(run.text);
    if (run.code) text = `<code>${text}</code>`;
    if (run.italic) text = `<em>${text}</em>`;
    if (run.bold) text = `<strong>${text}</strong>`;
    return text;
  }).join("");
}

export function letterClipboard(content: string): { plainText: string; html: string } {
  const blocks = parseChapter("", content).blocks;
  const plainText = blocks.map((block) => {
    if (block.kind === "break") return "#";
    if (block.kind === "heading") return plain(block.runs);
    return plain(block.runs);
  }).join("\n\n");
  const html = blocks.map((block) => {
    if (block.kind === "break") return "<p>#</p>";
    if (block.kind === "heading") return `<h${Math.min(block.level, 6)}>${renderRuns(block.runs)}</h${Math.min(block.level, 6)}>`;
    const tag = block.style === "quote" ? "blockquote" : "p";
    return `<${tag}>${renderRuns(block.runs)}</${tag}>`;
  }).join("\n");
  return { plainText, html };
}

export async function copyLetter(content: string): Promise<void> {
  const { plainText, html } = letterClipboard(content);
  if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
    try {
      await navigator.clipboard.write([new ClipboardItem({
        "text/html": new Blob([html], { type: "text/html" }),
        "text/plain": new Blob([plainText], { type: "text/plain" }),
      })]);
      return;
    } catch {
      // Some browsers allow plain-text writes but not rich clipboard items.
    }
  }
  if (!navigator.clipboard?.writeText) throw new Error("Clipboard access isn't available in this browser.");
  await navigator.clipboard.writeText(plainText);
}

export function letterDocx(letterName: string, content: string): Uint8Array {
  const chapter = parseChapter(letterName, content);
  const book: Book = {
    id: letterName,
    title: letterName,
    author: "",
    words: countWords(content),
    chapters: [chapter],
  };
  return buildDocx(book, { titlePage: false });
}

export function letterFilename(novel: string, letter: string): string {
  const safe = (value: string) => value.replace(/[\\/:*?"<>|]/g, "-").trim() || "Untitled";
  return `${safe(novel)} – ${safe(letter)}.docx`;
}

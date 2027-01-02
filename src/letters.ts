import type { LetterKind } from "../shared/types";
import { parseChapter, plain, type Block, type Run } from "./export/model";

/** Words on a single-spaced page, for a synopsis's page count. */
export const WORDS_PER_PAGE = 500;

export const KIND_NAMES: Record<LetterKind, string> = { query: "Query letter", synopsis: "Synopsis", other: "Other" };

/** "312 words" for a query; "1,140 words · about 3 pages" for a synopsis or other letter. */
export function lengthLine(kind: LetterKind, words: number): string {
  const count = `${words.toLocaleString("en-US")} ${words === 1 ? "word" : "words"}`;
  if (kind === "query") return count;
  const pages = Math.max(1, Math.ceil(words / WORDS_PER_PAGE));
  return `${count} · about ${pages} ${pages === 1 ? "page" : "pages"}`;
}

const BREAK = /^\s*(?:(?:\*\s*){3,}|(?:-\s*){3,}|#)\s*$/;

/** The letter in paragraphs: each either a scene-break line (kept as written) or parsed blocks. */
function paragraphs(markdown: string): ({ line: string } | { blocks: Block[] })[] {
  return markdown
    .replace(/\r\n?/g, "\n")
    .split(/\n\s*\n/)
    .filter((p) => p.trim())
    .map((p) => (BREAK.test(p) ? { line: p.trim() } : { blocks: parseChapter("", p).blocks }));
}

/** Plain text for the clipboard: markdown marks removed, scene-break lines kept, a blank line between paragraphs. */
export function letterPlain(markdown: string): string {
  return paragraphs(markdown)
    .flatMap((p) => ("line" in p ? [p.line] : p.blocks.filter((b) => b.kind !== "break").map((b) => plain(b.runs))))
    .join("\n\n");
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function runHtml(r: Run): string {
  if (r.br) return "<br>";
  let out = esc(r.text);
  if (r.italic) out = `<em>${out}</em>`;
  if (r.bold) out = `<strong>${out}</strong>`;
  if (r.strike) out = `<del>${out}</del>`;
  if (r.underline) out = `<u>${out}</u>`;
  return out;
}

/** HTML for the clipboard, keeping inline formatting for pasting into an email or a form. */
export function letterHtml(markdown: string): string {
  return paragraphs(markdown)
    .flatMap((p) => ("line" in p
      ? [`<p style="text-align:center">${esc(p.line)}</p>`]
      : p.blocks.filter((b) => b.kind !== "break").map((b) => `<p>${b.runs.map(runHtml).join("")}</p>`)))
    .join("\n");
}

/** Put a letter on the clipboard as HTML and plain text, or plain text where the browser can't do both. */
export async function copyLetter(markdown: string): Promise<void> {
  await copyRich(letterPlain(markdown), letterHtml(markdown));
}

/** Put text on the clipboard with its formatting, or plain where the browser can't do both. */
export async function copyRich(text: string, html: string): Promise<void> {
  if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/plain": new Blob([text], { type: "text/plain" }),
          "text/html": new Blob([html], { type: "text/html" }),
        }),
      ]);
      return;
    } catch {
      /* fall back to plain text */
    }
  }
  await navigator.clipboard.writeText(text);
}

/** A letter's unsaved text on this device, waiting to be sent. */
export interface LetterDraft {
  content: string;
  base_version: number;
  saved_at: number;
}

const draftKey = (letterId: string) => `lantern:letter-draft:${letterId}`;

/** Whether this browser will keep drafts; letters can't be edited without them. */
export function draftsAvailable(): boolean {
  try {
    const probe = "lantern:letter-draft:probe";
    localStorage.setItem(probe, "1");
    localStorage.removeItem(probe);
    return true;
  } catch {
    return false;
  }
}

export function readDraft(letterId: string): LetterDraft | null {
  try {
    const raw = localStorage.getItem(draftKey(letterId));
    if (!raw) return null;
    const d = JSON.parse(raw) as LetterDraft;
    return typeof d.content === "string" && typeof d.base_version === "number" ? d : null;
  } catch {
    return null;
  }
}

/** Keep a draft on this device. Throws when storage refuses, so the editor can stop. */
export function writeDraft(letterId: string, draft: LetterDraft) {
  localStorage.setItem(draftKey(letterId), JSON.stringify(draft));
}

export function clearDraft(letterId: string) {
  try {
    localStorage.removeItem(draftKey(letterId));
  } catch {
    /* nothing to clear */
  }
}

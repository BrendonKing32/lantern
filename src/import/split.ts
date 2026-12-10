import type { ImportComment } from "./comments";
import type { ImportAct, ImportChapter, ImportPlan, ImportWarning } from "./plan";
import type { RestoreBackup } from "../../shared/restore";

/** What a parser reads a file into, before it is split into chapters. */
export type Block =
  | { kind: "heading"; level: number; text: string }
  /** Markdown, already escaped where the source wasn't markdown. */
  | { kind: "paragraph"; markdown: string }
  /** A scene break inside a chapter. */
  | { kind: "break" }
  /** A page or section break. */
  | { kind: "page" };

export type SplitRule =
  | { kind: "heading"; level: 1 | 2 | 3 }
  | { kind: "chapter-lines" }
  | { kind: "page-breaks" }
  | { kind: "none" };

/** A file read into blocks, which the writer can split different ways, or already split (one file per chapter). */
export type ParsedFile =
  | { kind: "blocks"; title: string; blocks: Block[]; warnings: ImportWarning[]; comments?: ImportComment[] }
  | {
    kind: "split";
    title: string;
    acts: ImportAct[];
    warnings: ImportWarning[];
    restore?: RestoreBackup;
    /** Every novel in a zip from Download everything; `title` and `acts` are the first one's. */
    novels?: { title: string; acts: ImportAct[]; restore?: RestoreBackup; warnings?: ImportWarning[]; error?: string }[];
  };

const SCENE_BREAK = "***";
const MAX_TITLE_LINE = 60;

/** A paragraph that is only scene-break characters, such as `* * *`, `#`, `~~~` or `◆`. */
export function isSceneBreak(text: string): boolean {
  const t = text.trim();
  return t.length > 0 && t.length <= 40 && /^[\s*#~\-–—•◆◇●○·_=+]+$/.test(t);
}

/** Escape characters that markdown would read as formatting, wherever they are. */
export function escapeInline(text: string): string {
  return text.replace(/[\\`*_[\]<]/g, (c) => `\\${c}`);
}

/** Escape line starts that would make a heading, quote, list or setext underline. */
export function escapeLineStarts(text: string): string {
  return text
    .split("\n")
    // Word comment markers are invisible, so a line that starts with one still needs escaping.
    .map((line) => line
      .replace(/^([\s\u{F0000}-\u{FFFFF}]*)([#>=])/u, "$1\\$2")
      .replace(/^([\s\u{F0000}-\u{FFFFF}]*)([-+])(\s|$)/u, "$1\\$2$3")
      .replace(/^([\s\u{F0000}-\u{FFFFF}]*)(\d+)([.)])(\s|$)/u, "$1$2\\$3$4"))
    .join("\n");
}

/** Escape text that isn't markdown so it reads exactly as typed. */
export function escapeMarkdown(text: string): string {
  return escapeLineStarts(escapeInline(text));
}

/** A heading's words, without markdown markers. */
export function plainTitle(markdown: string): string {
  return markdown.replace(/\\(.)/g, "$1").replace(/[*_`]/g, "").replace(/\s+/g, " ").trim();
}

const CHAPTER_LINE = /^(chapter|part|book|prologue|epilogue|interlude)\b/i;
const ACT_LINE = /^(part|book)\b/i;
const NUMBER_LINE = /^(\d{1,3}|[ivxlcdm]{1,7})\.?$/i;

function chapterLine(block: Block): "act" | "chapter" | null {
  if (block.kind !== "paragraph") return null;
  const text = plainTitle(block.markdown);
  if (!text || text.length > MAX_TITLE_LINE || text.includes("\n")) return null;
  if (ACT_LINE.test(text)) return "act";
  if (CHAPTER_LINE.test(text) || NUMBER_LINE.test(text)) return "chapter";
  return null;
}

function words(blocks: Block[]): number {
  return blocks.reduce((n, b) => n + (b.kind === "paragraph" ? b.markdown.split(/\s+/).filter(Boolean).length : 0), 0);
}

/** Chapter text from its blocks: paragraphs separated by blank lines, scene breaks as `***`. */
export function blocksToMarkdown(blocks: Block[]): string {
  const parts: string[] = [];
  for (const block of blocks) {
    if (block.kind === "paragraph") parts.push(block.markdown);
    else if (block.kind === "heading") parts.push(`${"#".repeat(Math.min(6, block.level))} ${block.text}`);
    else if (parts.length && parts[parts.length - 1] !== SCENE_BREAK) parts.push(SCENE_BREAK);
  }
  while (parts[parts.length - 1] === SCENE_BREAK) parts.pop();
  while (parts[0] === SCENE_BREAK) parts.shift();
  return parts.join("\n\n");
}

const FRONT_MATTER = /\b(copyright|all rights reserved|isbn|dedicat|contents|acknowledg|first published|for my|also by)\b|©/i;

/** Text before the first chapter: front matter (left out by default), or a chapter if it reads like prose. */
function preamble(blocks: Block[], title: string): { frontMatter: ImportChapter[]; chapter: ImportChapter | null } {
  const content = blocksToMarkdown(blocks.filter((b) => b.kind !== "heading" || plainTitle(b.text) !== title));
  if (!content.trim()) return { frontMatter: [], chapter: null };
  const prose = words(blocks) >= 60 && !blocks.some((b) => b.kind === "paragraph" && FRONT_MATTER.test(b.markdown));
  const piece = { title: prose ? "Untitled chapter" : "Front matter", content };
  return prose ? { frontMatter: [], chapter: piece } : { frontMatter: [piece], chapter: null };
}

function isStart(rule: SplitRule, block: Block): "act" | "chapter" | null {
  switch (rule.kind) {
    case "heading":
      if (block.kind !== "heading") return null;
      if (block.level === rule.level) return "chapter";
      return block.level === rule.level - 1 ? "act" : null;
    case "chapter-lines":
      return chapterLine(block);
    case "page-breaks":
      return block.kind === "page" ? "chapter" : null;
    case "none":
      return null;
  }
}

function titleOf(block: Block): string {
  if (block.kind === "heading") return plainTitle(block.text);
  if (block.kind === "paragraph") return plainTitle(block.markdown);
  return "";
}

/** Split blocks into acts and chapters by a rule. */
export function splitBlocks(parsed: Extract<ParsedFile, { kind: "blocks" }>, rule: SplitRule): ImportPlan {
  const acts: ImportAct[] = [];
  let act: ImportAct | null = null;
  let chapter: { title: string; blocks: Block[] } | null = null;
  const before: Block[] = [];
  const close = () => {
    if (!chapter) return;
    let { blocks } = chapter;
    let title = chapter.title;
    // A page-break chapter is titled by its first line when that line is short.
    if (rule.kind === "page-breaks") {
      const first = blocks.findIndex((b) => b.kind !== "page" && b.kind !== "break");
      const line = first === -1 ? "" : titleOf(blocks[first]);
      if (line && line.length <= MAX_TITLE_LINE && !line.includes("\n")) {
        title = line;
        blocks = blocks.slice(first + 1);
      }
    }
    if (!act) { act = { title: "", chapters: [] }; acts.push(act); }
    act.chapters.push({ title: title || `Chapter ${acts.reduce((n, a) => n + a.chapters.length, 0) + 1}`, content: blocksToMarkdown(blocks) });
    chapter = null;
  };
  for (const block of parsed.blocks) {
    const start = isStart(rule, block);
    if (start === "act") {
      close();
      act = { title: titleOf(block), chapters: [] };
      acts.push(act);
    } else if (start === "chapter") {
      close();
      chapter = { title: rule.kind === "page-breaks" ? "" : titleOf(block), blocks: [] };
    } else if (chapter) {
      chapter.blocks.push(block);
    } else if ((block.kind === "page" || block.kind === "break") && rule.kind !== "none") {
      // A break with no chapter open (say, between a part title and its first chapter) holds no text.
      continue;
    } else if (rule.kind === "page-breaks" || rule.kind === "none") {
      chapter = { title: "", blocks: [block] };
    } else if (act && act.chapters.length === 0 && acts.length > 0) {
      // Text between an act heading and its first chapter opens that act's first chapter.
      chapter = { title: "", blocks: [block] };
    } else {
      before.push(block);
    }
  }
  close();
  const { frontMatter, chapter: opening } = preamble(before, parsed.title);
  if (opening) {
    if (!acts.length) acts.push({ title: "", chapters: [] });
    acts[0].chapters.unshift(opening);
  }
  const nonEmpty = acts.filter((a) => a.chapters.length || a.title);
  return {
    title: parsed.title,
    acts: nonEmpty.length ? nonEmpty : [{ title: "", chapters: [] }],
    frontMatter,
    warnings: parsed.warnings,
  };
}

/** The rules worth offering, in order, with how many chapters each gives. */
export function splitOptions(parsed: Extract<ParsedFile, { kind: "blocks" }>): Array<{ rule: SplitRule; chapters: number }> {
  const rules: SplitRule[] = [
    { kind: "heading", level: 1 }, { kind: "heading", level: 2 }, { kind: "heading", level: 3 },
    { kind: "chapter-lines" }, { kind: "page-breaks" }, { kind: "none" },
  ];
  return rules
    .map((rule) => ({ rule, chapters: rule.kind === "none" ? 1 : parsed.blocks.filter((b) => isStart(rule, b) === "chapter").length }))
    .filter((option) => option.rule.kind === "none" || option.chapters > 0);
}

/** The first rule, in the spec's order, that finds at least two chapters; otherwise "none". */
export function defaultRule(parsed: Extract<ParsedFile, { kind: "blocks" }>): SplitRule {
  return splitOptions(parsed).find((option) => option.chapters >= 2)?.rule ?? { kind: "none" };
}

/** The import plan for a parsed file: its own split, or the given or default rule. */
export function planFor(parsed: ParsedFile, rule?: SplitRule): ImportPlan {
  if (parsed.kind === "split") return { title: parsed.title, acts: parsed.acts, frontMatter: [], warnings: parsed.warnings, ...(parsed.restore ? { restore: parsed.restore } : {}) };
  const plan = splitBlocks(parsed, rule ?? defaultRule(parsed));
  return parsed.comments?.length ? { ...plan, comments: parsed.comments } : plan;
}

/** A file's name without its extension, as a fallback title. */
export function titleFromName(name: string): string {
  const base = name.replace(/^.*[\\/]/, "").replace(/\.[^.]+$/, "").replace(/[_]+/g, " ").trim();
  return base || "Untitled novel";
}

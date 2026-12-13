import { countWords } from "../../shared/wordcount";
import type { ImportComment } from "./comments";
import type { RestoreBackup } from "../../shared/restore";

export interface ImportChapter {
  title: string;
  /** Markdown, exactly as it will be saved. */
  content: string;
}

/** A book without parts is one act with an empty title. */
export interface ImportAct {
  title: string;
  chapters: ImportChapter[];
}

export interface ImportWarning {
  kind: "image" | "table" | "footnote" | "comment" | "tracked-change" | "field" | "unknown";
  /** Where it was, such as "Chapter 4" or the file name. */
  where: string;
  count: number;
  /** Text that didn't come across, such as a footnote's words, so nothing is lost silently. */
  detail?: string;
}

export interface ImportPlan {
  title: string;
  acts: ImportAct[];
  /** Title page, copyright, contents and so on: shown in the preview, left out by default. */
  frontMatter: ImportChapter[];
  warnings: ImportWarning[];
  /** Word comments, marked in the chapter text until import (see comments.ts). */
  comments?: ImportComment[];
  restore?: RestoreBackup;
}

export const MAX_IMPORT_CHAPTERS = 500;
export const MAX_IMPORT_BYTES = 20 * 1024 * 1024;
export const MAX_CHAPTER_BYTES = 5 * 1024 * 1024;

/** A chapter's place in the plan. */
export interface ChapterRef {
  act: number;
  chapter: number;
}

const bytes = (text: string) => new TextEncoder().encode(text).length;
const cloneActs = (plan: ImportPlan) => plan.acts.map((act) => ({ ...act, chapters: [...act.chapters] }));

function get(plan: ImportPlan, at: ChapterRef): ImportChapter {
  const chapter = plan.acts[at.act]?.chapters[at.chapter];
  if (!chapter) throw new RangeError("No such chapter in the import");
  return chapter;
}

/** The chapter before `at`, possibly the last chapter of an earlier act. */
function previous(plan: ImportPlan, at: ChapterRef): ChapterRef | null {
  if (at.chapter > 0) return { act: at.act, chapter: at.chapter - 1 };
  for (let act = at.act - 1; act >= 0; act--) {
    if (plan.acts[act].chapters.length) return { act, chapter: plan.acts[act].chapters.length - 1 };
  }
  return null;
}

function join(a: string, b: string): string {
  if (!a) return b;
  if (!b) return a;
  return `${a}\n\n${b}`;
}

/** Add a chapter's text to the end of the chapter before it, keeping the earlier title. */
export function mergeWithPrevious(plan: ImportPlan, at: ChapterRef): ImportPlan {
  const chapter = get(plan, at);
  const into = previous(plan, at);
  if (!into) return plan;
  const acts = cloneActs(plan);
  const target = acts[into.act].chapters[into.chapter];
  acts[into.act].chapters[into.chapter] = { ...target, content: join(target.content, chapter.content) };
  acts[at.act].chapters.splice(at.chapter, 1);
  return { ...plan, acts };
}

/**
 * Split a chapter in two at a character offset, usually a paragraph boundary. The blank lines
 * at the split are dropped; every other character is kept.
 */
export function splitAt(plan: ImportPlan, at: ChapterRef, offset: number, title = "Untitled chapter"): ImportPlan {
  const chapter = get(plan, at);
  if (!Number.isInteger(offset) || offset <= 0 || offset >= chapter.content.length) return plan;
  const acts = cloneActs(plan);
  const head = chapter.content.slice(0, offset).replace(/\n+$/, "");
  const tail = chapter.content.slice(offset).replace(/^\n+/, "");
  acts[at.act].chapters.splice(at.chapter, 1, { ...chapter, content: head }, { title, content: tail });
  return { ...plan, acts };
}

export function rename(plan: ImportPlan, at: ChapterRef, title: string): ImportPlan {
  const acts = cloneActs(plan);
  acts[at.act].chapters[at.chapter] = { ...get(plan, at), title };
  return { ...plan, acts };
}

export function renameAct(plan: ImportPlan, act: number, title: string): ImportPlan {
  const acts = cloneActs(plan);
  if (!acts[act]) throw new RangeError("No such act in the import");
  acts[act] = { ...acts[act], title };
  return { ...plan, acts };
}

/** Import a piece of front matter as the book's first chapter. */
export function frontMatterToChapter(plan: ImportPlan, index: number): ImportPlan {
  const piece = plan.frontMatter[index];
  if (!piece) return plan;
  const acts = cloneActs(plan);
  if (!acts.length) acts.push({ title: "", chapters: [] });
  acts[0].chapters.unshift(piece);
  return { ...plan, acts, frontMatter: plan.frontMatter.filter((_, i) => i !== index) };
}

/** Leave a chapter out of the import, keeping it under front matter so it can come back. */
export function chapterToFrontMatter(plan: ImportPlan, at: ChapterRef): ImportPlan {
  const chapter = get(plan, at);
  const acts = cloneActs(plan);
  acts[at.act].chapters.splice(at.chapter, 1);
  return { ...plan, acts, frontMatter: [...plan.frontMatter, chapter] };
}

export interface PlanStats {
  chapters: number;
  words: number;
  bytes: number;
  tooManyChapters: boolean;
  tooLarge: boolean;
  /** Chapters over the 5 MB a chapter can hold. */
  largeChapters: ChapterRef[];
  /** Whether the plan can be imported as it stands. */
  ok: boolean;
}

/** Totals and limits for the chapters that will be imported (not front matter). */
export function planStats(plan: ImportPlan): PlanStats {
  let chapters = 0;
  let words = 0;
  let size = 0;
  const largeChapters: ChapterRef[] = [];
  plan.acts.forEach((act, a) => act.chapters.forEach((chapter, c) => {
    chapters++;
    words += countWords(chapter.content);
    const b = bytes(chapter.content);
    size += b;
    if (b > MAX_CHAPTER_BYTES) largeChapters.push({ act: a, chapter: c });
  }));
  const tooManyChapters = chapters > MAX_IMPORT_CHAPTERS;
  const tooLarge = size > MAX_IMPORT_BYTES;
  return { chapters, words, bytes: size, tooManyChapters, tooLarge, largeChapters, ok: chapters > 0 && !tooManyChapters && !tooLarge && !largeChapters.length };
}

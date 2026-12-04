import { countWords } from "../shared/wordcount";
import type { SampleUnit } from "../shared/types";

/** Words on a manuscript-format page. */
export const WORDS_PER_PAGE = 250;

export interface SampleChapter {
  title: string;
  part?: string;
  content: string;
}

export interface Sample {
  chapters: SampleChapter[];
  words: number;
  /** Where it stops: the chapter's number and title, and the start of its last paragraph. */
  ends: { chapter: number; title: string; excerpt: string } | null;
}

const BREAK = /^\s*(?:(?:\*\s*){3,}|(?:-\s*){3,}|#)\s*$/;
const excerpt = (paragraph: string) => {
  const words = paragraph.replace(/[*_#>]/g, "").trim().split(/\s+/);
  return words.slice(0, 5).join(" ") + (words.length > 5 ? "…" : "");
};

/**
 * The sample a recipient wants, from the milestone's chapters: the first `amount` whole chapters,
 * or whole paragraphs from the start until the next would pass the words (pages at 250 words),
 * always at least one paragraph. No unit means the whole manuscript. Scene breaks are kept.
 */
export function buildSample(chapters: SampleChapter[], unit: SampleUnit, amount: number | null): Sample {
  const lastParagraph = (content: string) => content.split(/\n\s*\n/).filter((p) => p.trim() && !BREAK.test(p)).at(-1) ?? "";
  const finish = (picked: SampleChapter[]): Sample => {
    const last = picked.at(-1);
    return {
      chapters: picked,
      words: picked.reduce((n, c) => n + countWords(c.content), 0),
      ends: last ? { chapter: picked.length, title: last.title, excerpt: excerpt(lastParagraph(last.content)) } : null,
    };
  };
  if (!unit || !amount) return finish(chapters);
  if (unit === "chapters") return finish(chapters.slice(0, amount));

  const limit = unit === "pages" ? amount * WORDS_PER_PAGE : amount;
  const picked: SampleChapter[] = [];
  let words = 0;
  let any = false;
  for (const chapter of chapters) {
    const kept: string[] = [];
    let full = false;
    for (const paragraph of chapter.content.replace(/\r\n?/g, "\n").split(/\n\s*\n/)) {
      if (!paragraph.trim()) continue;
      const n = countWords(paragraph);
      if (any && words + n > limit) {
        full = true;
        break;
      }
      kept.push(paragraph);
      words += n;
      if (n > 0) any = true;
    }
    // A scene break left dangling at the cut adds nothing.
    while (kept.length && BREAK.test(kept[kept.length - 1])) kept.pop();
    if (kept.length) picked.push({ ...chapter, content: kept.join("\n\n") });
    if (full) break;
  }
  return finish(picked);
}

/** "Ends in chapter 3, ‘She closed the door…’ · 12,380 words". */
export function sampleEnds(sample: Sample): string {
  if (!sample.ends) return "Nothing to send yet.";
  return `Ends in chapter ${sample.ends.chapter}, ‘${sample.ends.excerpt}’ · ${sample.words.toLocaleString("en-US")} words`;
}

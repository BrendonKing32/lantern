import { anchorFor, commentRanges, stripMarkers } from "./comments";
import type { ImportPlan } from "./plan";

/** A Word comment, saved as a margin note on its passage. `chapter` counts chapters across acts. */
export interface ImportNote {
  chapter: number;
  quote: string;
  prefix: string;
  suffix: string;
  body: string;
}

/** The body of `POST /api/imports`: the chapters to import, without front matter left out. */
export interface ImportRequest {
  importId: string;
  projectId?: string;
  title: string;
  acts: { title: string; chapters: { title: string; content: string }[] }[];
  notes?: ImportNote[];
}

export interface ImportResult {
  projectId: string;
  firstChapterId: string;
  chapters: number;
  words: number;
}

/**
 * Build the request for a plan. Front matter stays out unless the writer moved it into a chapter.
 * Word comments become notes anchored in each chapter's final text (unless `comments` is false),
 * and their markers are always stripped from what is saved.
 */
export function importRequest(plan: ImportPlan, importId: string, projectId?: string, options: { comments?: boolean } = {}): ImportRequest {
  const notes: ImportNote[] = [];
  const byId = new Map((plan.comments ?? []).map((c) => [c.id, c]));
  let index = 0;
  const acts = plan.acts
    .filter((act) => act.chapters.length)
    .map((act) => ({
      title: stripMarkers(act.title).trim(),
      chapters: act.chapters.map((c) => {
        const { clean, ranges } = commentRanges(c.content);
        if (options.comments !== false) {
          for (const [id, range] of [...ranges].sort((a, b) => a[1].from - b[1].from)) {
            const comment = byId.get(id);
            const anchor = comment && anchorFor(clean, range.from, range.to);
            if (!comment || !anchor) continue;
            const body = `${comment.author}: ${comment.text}`;
            notes.push({ chapter: index, ...anchor, body: body.length > 4000 ? `${body.slice(0, 3999)}…` : body });
          }
        }
        index++;
        return { title: stripMarkers(c.title).trim() || "Untitled chapter", content: clean };
      }),
    }));
  return {
    importId,
    ...(projectId ? { projectId } : {}),
    title: stripMarkers(plan.title).trim() || "Untitled novel",
    acts,
    ...(notes.length ? { notes } : {}),
  };
}

/** Paragraph starts in a chapter, as offsets: where "Split here" can cut it. */
export function paragraphStarts(content: string): number[] {
  const starts: number[] = [];
  for (const m of content.matchAll(/\n{2,}(?=\S)/g)) starts.push(m.index + m[0].length);
  return starts;
}

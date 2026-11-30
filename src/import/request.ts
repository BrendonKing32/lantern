import type { ImportPlan } from "./plan";

/** The body of `POST /api/imports`: the chapters to import, without front matter left out. */
export interface ImportRequest {
  importId: string;
  projectId?: string;
  title: string;
  acts: { title: string; chapters: { title: string; content: string }[] }[];
}

export interface ImportResult {
  projectId: string;
  firstChapterId: string;
  chapters: number;
  words: number;
}

/** Build the request for a plan. Front matter stays out unless the writer moved it into a chapter. */
export function importRequest(plan: ImportPlan, importId: string, projectId?: string): ImportRequest {
  return {
    importId,
    ...(projectId ? { projectId } : {}),
    title: plan.title.trim() || "Untitled novel",
    acts: plan.acts
      .filter((act) => act.chapters.length)
      .map((act) => ({
        title: act.title.trim(),
        chapters: act.chapters.map((c) => ({ title: c.title.trim() || "Untitled chapter", content: c.content })),
      })),
  };
}

/** Paragraph starts in a chapter, as offsets: where "Split here" can cut it. */
export function paragraphStarts(content: string): number[] {
  const starts: number[] = [];
  for (const m of content.matchAll(/\n{2,}(?=\S)/g)) starts.push(m.index + m[0].length);
  return starts;
}

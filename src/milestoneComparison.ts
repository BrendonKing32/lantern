import type { ChapterMeta, MilestoneChapter } from "../shared/types";

export function classifyMilestoneChapters(then: MilestoneChapter[], now: ChapterMeta[]) {
  const old = new Map(then.map((chapter) => [chapter.chapter_id, chapter]));
  const current = new Map(now.map((chapter) => [chapter.id, chapter]));
  const oldOrder = then.filter((chapter) => current.has(chapter.chapter_id)).map((chapter) => chapter.chapter_id);
  const newOrder = now.filter((chapter) => old.has(chapter.id)).map((chapter) => chapter.id);
  const reorderedIds = movedChapters(oldOrder, newOrder);
  return {
    rows: [
      ...now.map((chapter) => ({ before: old.get(chapter.id), now: chapter })),
      ...then.filter((chapter) => !current.has(chapter.chapter_id)).map((chapter) => ({ before: chapter, now: undefined })),
    ],
    added: now.filter((chapter) => !old.has(chapter.id)).length,
    removed: then.filter((chapter) => !current.has(chapter.chapter_id)).length,
    renamed: now.filter((chapter) => old.has(chapter.id) && old.get(chapter.id)!.title !== chapter.title).length,
    reordered: reorderedIds.size > 0,
    reorderedIds,
  };
}

/** The chapters that moved: those outside the longest run that kept its old relative order. */
function movedChapters(oldOrder: string[], newOrder: string[]): Set<string> {
  const oldIndex = new Map(oldOrder.map((id, i) => [id, i]));
  const tails: number[] = [];
  const previous: number[] = [];
  newOrder.forEach((id, i) => {
    const at = oldIndex.get(id)!;
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (oldIndex.get(newOrder[tails[mid]])! < at) lo = mid + 1;
      else hi = mid;
    }
    previous[i] = lo > 0 ? tails[lo - 1] : -1;
    tails[lo] = i;
  });
  const kept = new Set<string>();
  for (let i = tails.length ? tails[tails.length - 1] : -1; i >= 0; i = previous[i]) kept.add(newOrder[i]);
  return new Set(newOrder.filter((id) => !kept.has(id)));
}

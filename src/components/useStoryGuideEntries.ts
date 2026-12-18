import { useCallback, useEffect, useMemo, useState } from "react";
import { cache } from "../local";
import { loadBible, loadNovelSeriesGuide } from "../sync";
import { guideIndex } from "../../shared/wikilinks";
import type { BibleEntry, GuideEntry, NovelSeriesGuide } from "../../shared/types";

const NO_SERIES: NovelSeriesGuide = { series: null, entries: [] };

/**
 * Story guide entries, for the Story Guide view and [[links]] in chapters. The novel view calls
 * this once and passes the list to both, kept sorted by name and cached for offline.
 *
 * When the novel is in a series, its links also reach the series' guide: `index` looks a name
 * up in the novel's own entries first, then the series'. `linkEntries` is both lists, novel
 * first, for the editor. Series entries are read here only; they're edited from the series.
 */
export function useStoryGuideEntries(projectId: string) {
  const [entries, setEntriesState] = useState<BibleEntry[]>([]);
  const [seriesGuide, setSeriesGuide] = useState<NovelSeriesGuide>(NO_SERIES);
  const setEntries = useCallback(
    (update: (list: BibleEntry[]) => BibleEntry[]) =>
      setEntriesState((list) => {
        const next = update(list).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
        void cache.setBible(projectId, next);
        return next;
      }),
    [projectId],
  );
  useEffect(() => {
    let live = true;
    setSeriesGuide(NO_SERIES);
    loadBible(projectId)
      .then(({ data }) => { if (live) setEntriesState(data); })
      .catch(() => {});
    // Fetched each time the novel opens, so a novel moved to another series links to its new guide.
    loadNovelSeriesGuide(projectId)
      .then(({ data }) => { if (live) setSeriesGuide(data); })
      .catch(() => {});
    return () => { live = false; };
  }, [projectId]);
  const index = useMemo(() => guideIndex(entries, seriesGuide.entries), [entries, seriesGuide]);
  const linkEntries = useMemo<GuideEntry[]>(() => [...entries, ...seriesGuide.entries], [entries, seriesGuide]);
  return { entries, setEntries, index, seriesGuide, linkEntries };
}

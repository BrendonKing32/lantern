import { useCallback, useEffect, useMemo, useState } from "react";
import { cache } from "../local";
import { loadBible } from "../sync";
import { entryIndex } from "../../shared/wikilinks";
import type { BibleEntry } from "../../shared/types";

/**
 * Story guide entries, for the Story Guide view and [[links]] in chapters. The novel view calls
 * this once and passes the list to both, kept sorted by name and cached for offline.
 */
export function useStoryGuideEntries(projectId: string) {
  const [entries, setEntriesState] = useState<BibleEntry[]>([]);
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
    loadBible(projectId)
      .then(({ data }) => setEntriesState(data))
      .catch(() => {});
  }, [projectId]);
  const index = useMemo(() => entryIndex(entries), [entries]);
  return { entries, setEntries, index };
}

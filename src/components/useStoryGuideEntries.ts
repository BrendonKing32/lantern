import { useCallback, useEffect, useMemo, useState } from "react";
import { cache } from "../local";
import { loadBible, loadNovelSeriesGuide } from "../sync";
import { useRelationships } from "./useRelationships";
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
 *
 * How the entries relate comes with them, and is read again on each return to the novel: it may have
 * joined or left a series since.
 */
export function useStoryGuideEntries(projectId: string) {
  const [entries, setEntriesState] = useState<BibleEntry[]>([]);
  const [seriesGuide, setSeriesGuide] = useState<NovelSeriesGuide>(NO_SERIES);
  // Which guides have loaded, so an entry that isn't there yet isn't taken for a deleted one.
  const [loaded, setLoaded] = useState({ novel: false, series: false });
  const { relationships, loaded: relationshipsLoaded, actions: relationshipActions, refresh: refreshRelationships } = useRelationships("novel", projectId);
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
    setLoaded({ novel: false, series: false });
    loadBible(projectId)
      .then(({ data }) => { if (live) { setEntriesState(data); setLoaded((l) => ({ ...l, novel: true })); } })
      .catch(() => {});
    let first = true;
    const stop = watchSeriesGuide(projectId, (guide) => {
      if (!first) refreshRelationships().catch(() => {});
      first = false;
      setSeriesGuide((old) => (sameSeriesGuide(old, guide) ? old : guide));
      setLoaded((l) => (l.series ? l : { ...l, series: true }));
    });
    return () => { live = false; stop(); };
  }, [projectId, refreshRelationships]);
  const { index, linkEntries } = useMemo(() => storyGuideLinks(entries, seriesGuide), [entries, seriesGuide]);
  return { entries, setEntries, index, seriesGuide, linkEntries, entriesLoaded: loaded.novel && loaded.series, relationships, relationshipsLoaded, relationshipActions };
}

/** The name lookup and the editor's list for a novel's entries and its series guide. */
export function storyGuideLinks(entries: BibleEntry[], seriesGuide: NovelSeriesGuide) {
  const linkEntries: GuideEntry[] = [...entries, ...seriesGuide.entries];
  return { index: guideIndex(entries, seriesGuide.entries), linkEntries };
}

/**
 * Whether two series guides would link the same way: the same series, and the same entries at the
 * same saved state. Keeping the old object then spares the editor re-marking links on every return.
 */
export function sameSeriesGuide(a: NovelSeriesGuide, b: NovelSeriesGuide): boolean {
  if (a === b) return true;
  if (a.series?.id !== b.series?.id || a.series?.title !== b.series?.title) return false;
  if (a.entries.length !== b.entries.length) return false;
  const saved = new Map(a.entries.map((e) => [e.id, e.updated_at]));
  return b.entries.every((e) => saved.get(e.id) === e.updated_at);
}

interface WatchEnv {
  load: (projectId: string) => Promise<{ data: NovelSeriesGuide }>;
  win: Pick<Window, "addEventListener" | "removeEventListener">;
  doc: Pick<Document, "addEventListener" | "removeEventListener" | "visibilityState">;
  online: () => boolean;
}

/**
 * Fetches a novel's series guide when it opens, then again whenever the writer comes back to it
 * (window focus, the tab shown again, the connection back), so a move to another series made on
 * the shelf, in another tab or on another device reaches its links without a reload. A return
 * while offline or while a fetch is still running fetches nothing. Returns a stop function; a
 * reply that arrives after it is ignored.
 */
export function watchSeriesGuide(
  projectId: string,
  onGuide: (guide: NovelSeriesGuide) => void,
  env: WatchEnv = { load: loadNovelSeriesGuide, win: window, doc: document, online: () => navigator.onLine },
): () => void {
  let live = true;
  let running = false;
  const fetchGuide = () => {
    running = true;
    env.load(projectId)
      .then(({ data }) => { if (live) onGuide(data); })
      .catch(() => {})
      .finally(() => { running = false; });
  };
  const again = () => {
    if (live && !running && env.online()) fetchGuide();
  };
  const shown = () => {
    if (env.doc.visibilityState === "visible") again();
  };
  // The first fetch runs offline too: it falls back to the guide saved on this device.
  fetchGuide();
  env.win.addEventListener("focus", again);
  env.win.addEventListener("online", again);
  env.doc.addEventListener("visibilitychange", shown);
  return () => {
    live = false;
    env.win.removeEventListener("focus", again);
    env.win.removeEventListener("online", again);
    env.doc.removeEventListener("visibilitychange", shown);
  };
}

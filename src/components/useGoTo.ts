import { useEffect, useMemo, useState } from "react";
import { goToIndex, novelIndex, type Place } from "../goTo";
import { cache } from "../local";
import { loadScenes, loadSeries, loadShelf, loadThreads } from "../sync";
import type { BibleEntry, ChapterMeta, PlotThread, ProjectSummary, SceneMeta, Series, SeriesEntry } from "../../shared/types";
import { useGoToBox, type GoTo } from "./useGoToBox";
import { VIEW_LABELS } from "./views";

// Search has its own button, so it isn't among the view labels.
const PLACES_TO_VIEW = [...VIEW_LABELS, ["search", "Search"]] as const;

/** A list the box reads: undefined until it loads, null when it can't be had. */
type List<T> = T[] | null | undefined;

/**
 * Cards and threads are only on the page in some views, and other novels never are, so the box reads
 * them as it opens: this device's copy straight away, then the server's.
 */
function useLists(projectId: string, open: boolean) {
  const [scenes, setScenes] = useState<List<SceneMeta>>(undefined);
  const [threads, setThreads] = useState<List<PlotThread>>(undefined);
  const [projects, setProjects] = useState<List<ProjectSummary>>(undefined);
  const [series, setSeries] = useState<List<Series>>(undefined);
  useEffect(() => {
    if (!open) return;
    let live = true;
    const read = <T,>(set: (change: (now: List<T>) => List<T>) => void, kept: Promise<T[] | undefined | null>, load: Promise<T[]>) => {
      let loaded = false;
      kept.then((list) => { if (live && !loaded && list) set(() => list); }, () => {});
      load.then((list) => { loaded = true; if (live) set(() => list); }, () => { if (live) set((now) => now ?? null); });
    };
    read(setScenes, cache.scenes(projectId).then((l) => l?.scenes), loadScenes(projectId).then(({ data }) => data.scenes));
    read(setThreads, cache.threads(projectId), loadThreads(projectId).then(({ data }) => data));
    read(setProjects, cache.shelf(), loadShelf().then(({ data }) => data));
    read(setSeries, cache.series(), loadSeries().then(({ data }) => data));
    return () => { live = false; };
  }, [projectId, open]);
  return { scenes, threads, projects, series };
}

interface Inputs {
  projectId: string;
  /** Whether the novel has opened. */
  ready: boolean;
  chapters: ChapterMeta[];
  entries: BibleEntry[];
  seriesEntries: SeriesEntry[];
  /** The keys of the places open now. */
  current: string[];
  /** Go there. False if the writer chose to stay with unsaved edits. */
  onGo: (place: Place) => boolean;
  /** Clears the way before the box opens, such as the chapter drawer. */
  onOpen: () => void;
}

/** **Go to** in a novel: everywhere in it, then the other novels on the shelf. */
export function useGoTo({ projectId, ready, chapters, entries, seriesEntries, current, onGo, onOpen }: Inputs): GoTo {
  const box = useGoToBox({ page: projectId, ready, onGo, onOpen });
  const { open } = box;
  const { scenes, threads, projects, series } = useLists(projectId, open);
  const index = useMemo(
    () => open ? goToIndex({ chapters, scenes: scenes ?? [], entries, seriesEntries, threads: threads ?? [], views: PLACES_TO_VIEW }) : [],
    [open, chapters, scenes, entries, seriesEntries, threads],
  );
  const novels = useMemo(() => open ? novelIndex(projects ?? [], series ?? [], projectId) : [], [open, projects, series, projectId]);
  return {
    ...box,
    index,
    novels,
    hint: "a chapter, scene, entry, thread or view, or another novel",
    loading: [scenes, threads, projects].includes(undefined),
    missing: scenes === null || threads === null,
    current,
  };
}

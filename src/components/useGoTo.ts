import { useEffect, useMemo, useRef, useState } from "react";
import { goToIndex, isGoToShortcut, withRecent, type Place } from "../goTo";
import { cache } from "../local";
import { loadScenes, loadThreads } from "../sync";
import type { BibleEntry, ChapterMeta, PlotThread, SceneMeta, SeriesEntry } from "../../shared/types";
import { VIEW_LABELS } from "./views";

// Search has its own button, so it isn't among the view labels.
const PLACES_TO_VIEW = [...VIEW_LABELS, ["search", "Search"]] as const;

const recentKey = (projectId: string) => `lantern:go-to:${projectId}`;

/** The last places chosen in this novel, newest first, kept for this tab. */
function recentChosen(projectId: string): string[] {
  try {
    const kept: unknown = JSON.parse(sessionStorage.getItem(recentKey(projectId)) ?? "[]");
    return Array.isArray(kept) ? kept.filter((key) => typeof key === "string") : [];
  } catch {
    return [];
  }
}

function rememberChosen(projectId: string, place: Place) {
  try {
    sessionStorage.setItem(recentKey(projectId), JSON.stringify(withRecent(recentChosen(projectId), place.key)));
  } catch {
    /* only a convenience */
  }
}

/** Scene cards or threads: undefined until they load, null when they can't be had. */
type List<T> = T[] | null | undefined;

/**
 * Cards and threads are only on the page in some views, so the box reads them as it opens: this
 * device's copy straight away, then the server's.
 */
function useCardsAndThreads(projectId: string, open: boolean) {
  const [scenes, setScenes] = useState<List<SceneMeta>>(undefined);
  const [threads, setThreads] = useState<List<PlotThread>>(undefined);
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
    return () => { live = false; };
  }, [projectId, open]);
  return { scenes, threads };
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

/** **Go to**: its shortcut, what it can find and the places chosen lately. */
export function useGoTo({ projectId, ready, chapters, entries, seriesEntries, current, onGo, onOpen }: Inputs) {
  const [open, setOpen] = useState(false);
  const { scenes, threads } = useCardsAndThreads(projectId, open);
  const index = useMemo(
    () => open ? goToIndex({ chapters, scenes: scenes ?? [], entries, seriesEntries, threads: threads ?? [], views: PLACES_TO_VIEW }) : [],
    [open, chapters, scenes, entries, seriesEntries, threads],
  );

  const show = () => {
    if (!ready || document.querySelector("dialog[open]")) return;
    // Chosen from a menu that has closed: closing the box gives the keyboard back to the menu's button.
    document.activeElement?.closest("details.desk-more")?.querySelector("summary")?.focus();
    onOpen();
    setOpen(true);
  };
  const showRef = useRef(show);
  showRef.current = show;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isGoToShortcut(e)) return;
      // Before the editor sees it: CodeMirror has a Go to line of its own on these keys.
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) showRef.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  return {
    open,
    show,
    close: () => setOpen(false),
    index,
    /** Cards or threads are still on their way, so a name that isn't found yet may be. */
    loading: scenes === undefined || threads === undefined,
    /** Cards or threads can't be had: no connection, and no copy on this device. */
    missing: scenes === null || threads === null,
    current,
    recent: open ? recentChosen(projectId) : [],
    choose: (place: Place) => {
      setOpen(false);
      if (onGo(place)) rememberChosen(projectId, place);
    },
  };
}

export type GoTo = ReturnType<typeof useGoTo>;

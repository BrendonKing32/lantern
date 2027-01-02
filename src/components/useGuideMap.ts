import { useCallback, useEffect, useRef, useState } from "react";
import { BIBLE_KINDS, type BibleKind } from "../../shared/types";
import { mayLeave } from "../leaveGuard";

/** Whether the Story Guide shows its **List** or its **Map**, and what the map shows. */
export interface GuideMap {
  on: boolean;
  /** The entry in the middle. Null for **Everyone**. */
  entryId: string | null;
  twoSteps: boolean;
  /** The kinds of entry left out. */
  without: BibleKind[];
  /** The chapter the map is **At**. Null for the whole book, and always in a series' guide. */
  chapterId: string | null;
}

const LIST: GuideMap = { on: false, entryId: null, twoSteps: false, without: [], chapterId: null };

function remembered(key: string): GuideMap {
  try {
    const kept = JSON.parse(sessionStorage.getItem(key) ?? "null") as Partial<GuideMap> | null;
    return {
      on: kept?.on === true,
      entryId: typeof kept?.entryId === "string" ? kept.entryId : null,
      twoSteps: kept?.twoSteps === true,
      without: BIBLE_KINDS.filter((kind) => Array.isArray(kept?.without) && kept.without.includes(kind)),
      chapterId: typeof kept?.chapterId === "string" ? kept.chapterId : null,
    };
  } catch {
    return LIST;
  }
}

/** The **List** and **Map** switch of a novel's or a series' Story Guide, kept for the visit. `openAtEntry` starts on the list. */
export function useGuideMap(guideId: string, openAtEntry: boolean) {
  const key = `lantern:guide-map:${guideId}`;
  const [map, setMap] = useState<GuideMap>(() => ({ ...remembered(key), ...(openAtEntry ? { on: false } : {}) }));
  const changeMap = useCallback((change: Partial<GuideMap>) => setMap((now) => {
    const next = { ...now, ...change };
    try {
      sessionStorage.setItem(key, JSON.stringify(next));
    } catch {
      /* only a convenience */
    }
    return next;
  }), [key]);
  return { map, changeMap };
}

/** Going between the list and the map by a button on one of them, with the keyboard going along. */
export function useMapMoves(map: GuideMap, onMap: (change: Partial<GuideMap>) => void) {
  const [fromEntry, setFromEntry] = useState(false);
  /** The list's open entry, to put the keyboard on. */
  const detail = useRef<HTMLDivElement>(null);
  const toDetail = useRef(false);
  useEffect(() => {
    if (!map.on && toDetail.current) detail.current?.focus();
    toDetail.current = false;
  }, [map.on]);
  /** The map, at one entry if it's given, unless the writer stays with a relationship they haven't saved. */
  const showMap = (entryId?: string) => {
    if (map.on || !mayLeave()) return;
    setFromEntry(!!entryId);
    onMap({ on: true, ...(entryId ? { entryId } : {}) });
  };
  /** Back to the list, at the entry that was just selected there. */
  const showEntry = () => {
    toDetail.current = true;
    onMap({ on: false });
  };
  return { detail, fromEntry, showMap, showEntry };
}

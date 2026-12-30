import { useCallback, useState } from "react";

/** Whether the Story Guide shows its **List** or its **Map**, and what the map shows. */
export interface GuideMap {
  on: boolean;
  /** The entry in the middle, once one was chosen. */
  entryId: string | null;
  twoSteps: boolean;
}

const LIST: GuideMap = { on: false, entryId: null, twoSteps: false };

function remembered(key: string): GuideMap {
  try {
    const kept = JSON.parse(sessionStorage.getItem(key) ?? "null") as Partial<GuideMap> | null;
    return {
      on: kept?.on === true,
      entryId: typeof kept?.entryId === "string" ? kept.entryId : null,
      twoSteps: kept?.twoSteps === true,
    };
  } catch {
    return LIST;
  }
}

/** The **List** and **Map** switch of a novel's Story Guide, kept for the visit. `openAtEntry` starts on the list. */
export function useGuideMap(projectId: string, openAtEntry: boolean) {
  const key = `lantern:guide-map:${projectId}`;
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

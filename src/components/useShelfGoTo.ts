import { useMemo } from "react";
import { shelfIndex, type Place } from "../goTo";
import { navigate, seriesGuideHash, seriesSearchHash, seriesTimelineHash } from "../router";
import type { ProjectSummary, Series } from "../../shared/types";
import { useGoToBox, type GoTo } from "./useGoToBox";

const NOTHING: never[] = [];

function goToPlace({ kind, id }: Place): boolean {
  switch (kind) {
    case "novel": navigate(id); return true;
    case "series_guide": window.location.hash = seriesGuideHash({ seriesId: id }); return true;
    case "series_search": window.location.hash = seriesSearchHash({ seriesId: id }); return true;
    case "series_timeline": window.location.hash = seriesTimelineHash({ seriesId: id }); return true;
    default: return false;
  }
}

/** **Go to** on the shelf: its novels, and each series' pages. */
export function useShelfGoTo(projects: ProjectSummary[] | null, series: Series[]): GoTo {
  const box = useGoToBox({ page: "shelf", ready: projects !== null, onGo: goToPlace });
  const index = useMemo(() => shelfIndex(projects ?? [], series), [projects, series]);
  return { ...box, index, novels: NOTHING, hint: "a novel, or a series' pages", loading: false, missing: false, current: NOTHING };
}

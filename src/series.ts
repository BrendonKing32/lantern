// Grouping the shelf by series. Pure, so the shelf and its tests share it.

import type { ProjectSummary, Series } from "../shared/types";

export interface SeriesGroup {
  series: Series;
  /** Novels on the shelf (not archived), in book order. */
  books: ProjectSummary[];
  /** Archived novels still in the series. */
  archived: number;
}

export interface SeriesPlace {
  series: Series;
  /** 1-based place in the series, archived novels counted. */
  number: number;
}

export interface GroupedShelf {
  groups: SeriesGroup[];
  /** Active novels outside any series, in the shelf's own order. */
  standalone: ProjectSummary[];
  placeOf: Map<string, SeriesPlace>;
}

export function groupShelf(projects: ProjectSummary[], series: Series[]): GroupedShelf {
  const byId = new Map(projects.map((p) => [p.id, p]));
  const placeOf = new Map<string, SeriesPlace>();
  const groups = series.map((s) => {
    s.project_ids.forEach((id, i) => placeOf.set(id, { series: s, number: i + 1 }));
    const members = s.project_ids.map((id) => byId.get(id)).filter((p): p is ProjectSummary => !!p);
    return {
      series: s,
      books: members.filter((p) => !p.archived_at),
      archived: members.filter((p) => p.archived_at).length,
    };
  });
  const standalone = projects.filter((p) => !p.archived_at && !placeOf.has(p.id));
  return { groups, standalone, placeOf };
}

/** `ids` with `id` moved one place earlier (-1) or later (+1); unchanged at either end. */
export function nudge(ids: string[], id: string, by: -1 | 1): string[] {
  const from = ids.indexOf(id);
  const to = from + by;
  if (from < 0 || to < 0 || to >= ids.length) return ids;
  const next = [...ids];
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}

/**
 * Move a shown novel past its shown neighbour. `visible` is the series' book order as the shelf
 * shows it (archived novels hidden); the archived ones keep their places in the full order.
 */
export function nudgeBook(all: string[], visible: string[], id: string, by: -1 | 1): string[] {
  const from = visible.indexOf(id);
  const neighbour = visible[from + by];
  if (from < 0 || neighbour === undefined) return all;
  const a = all.indexOf(id);
  const b = all.indexOf(neighbour);
  if (a < 0 || b < 0) return all;
  const next = [...all];
  [next[a], next[b]] = [next[b], next[a]];
  return next;
}

export const SERIES_OFFLINE = "Changing a series needs a connection. Go online and try again.";

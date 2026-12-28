import { useEffect, useRef, useState } from "react";
import { mayLeave } from "./leaveGuard";

export interface Route {
  projectId?: string;
  chapterId?: string;
  /** A Story Guide entry or scene card to open once, such as one just captured from the shelf. */
  open?: OpenItem;
  shareToken?: string;
  changelog?: boolean;
  themes?: boolean;
  /** A series' own Story Guide, opened from the shelf or from a novel in it. */
  seriesGuide?: SeriesGuideRoute;
  /** Search through the saved chapter text of a series' novels. */
  seriesSearch?: SeriesSearchRoute;
  /** The scene cards of a series' novels in story order. */
  seriesTimeline?: SeriesTimelineRoute;
  /** Text to find and select in the chapter once it opens, such as a series search result. */
  find?: string;
  /** Which copy of `find` to select, from 0, when the same text appears more than once. */
  findOccurrence?: number;
}

export interface SeriesSearchRoute {
  seriesId: string;
  query?: string;
  matchCase?: boolean;
  /** Search archived novels in the series too. */
  archived?: boolean;
}

export interface SeriesTimelineRoute {
  seriesId: string;
  archived?: boolean;
}

export interface SeriesGuideRoute {
  seriesId: string;
  /** An entry to select once the guide opens. */
  entryId?: string;
  /** The novel it was opened from, to go straight back to. */
  fromProjectId?: string;
}

export interface OpenItem {
  view: "bible" | "scenes";
  id: string;
}

const OPEN_SEGMENT = { bible: "guide", scenes: "scenes" } as const;

export function parseRoute(pathname: string, hash: string): Route {
  const share = pathname.match(/^\/share\/([^/]+)\/?$/);
  if (share) return { shareToken: decodeURIComponent(share[1]) };
  if (/^#\/changelog\/?$/.test(hash)) return { changelog: true };
  if (/^#\/themes\/?$/.test(hash)) return { themes: true };
  const guide = hash.match(/^#\/series\/([^/?]+)\/guide\/?(?:\?(.*))?$/);
  if (guide) {
    const q = new URLSearchParams(guide[2] ?? "");
    return {
      seriesGuide: {
        seriesId: decodeURIComponent(guide[1]),
        ...(q.get("entry") ? { entryId: q.get("entry")! } : {}),
        ...(q.get("from") ? { fromProjectId: q.get("from")! } : {}),
      },
    };
  }
  const view = hash.match(/^#\/series\/([^/?]+)\/(search|timeline)\/?(?:\?(.*))?$/);
  if (view) {
    const seriesId = decodeURIComponent(view[1]);
    const q = new URLSearchParams(view[3] ?? "");
    const archived = q.get("archived") === "1" ? { archived: true } : {};
    if (view[2] === "timeline") return { seriesTimeline: { seriesId, ...archived } };
    return {
      seriesSearch: {
        seriesId,
        ...(q.get("q") ? { query: q.get("q")! } : {}),
        ...(q.get("case") === "1" ? { matchCase: true } : {}),
        ...archived,
      },
    };
  }
  const find = hash.match(/^#\/p\/([^/?]+)\/([^/?]+)\/?\?(.*)$/);
  if (find) {
    const params = new URLSearchParams(find[3]);
    const text = params.get("find");
    const nth = params.get("nth");
    // Only a whole number of 0 or more picks a copy; anything else is ignored.
    const occurrence = nth !== null && /^\d+$/.test(nth) ? Number(nth) : undefined;
    return {
      projectId: find[1],
      chapterId: find[2],
      ...(text ? { find: text, ...(occurrence ? { findOccurrence: occurrence } : {}) } : {}),
    };
  }
  const open = hash.match(/^#\/p\/([^/]+)\/(guide|scenes)\/([^/]+)\/?$/);
  if (open) return { projectId: open[1], open: { view: open[2] === "guide" ? "bible" : "scenes", id: decodeURIComponent(open[3]) } };
  const m = hash.match(/^#\/p\/([^/]+)(?:\/([^/]+))?/);
  return m ? { projectId: m[1], chapterId: m[2] } : {};
}

/** Open a novel at its Story Guide or Scenes with one entry or card selected. */
export function openItem(projectId: string, item: OpenItem) {
  window.location.hash = `#/p/${projectId}/${OPEN_SEGMENT[item.view]}/${encodeURIComponent(item.id)}`;
}

/** The address of a series' Story Guide, optionally at one entry and with a way back to a novel. */
export function seriesGuideHash({ seriesId, entryId, fromProjectId }: SeriesGuideRoute): string {
  const q = new URLSearchParams();
  if (entryId) q.set("entry", entryId);
  if (fromProjectId) q.set("from", fromProjectId);
  const query = q.toString();
  return `#/series/${encodeURIComponent(seriesId)}/guide${query ? `?${query}` : ""}`;
}

export function openSeriesGuide(route: SeriesGuideRoute) {
  window.location.hash = seriesGuideHash(route);
}

/** The address of a series search, run for `query` when one is given. */
export function seriesSearchHash({ seriesId, query, matchCase, archived }: SeriesSearchRoute): string {
  const q = new URLSearchParams();
  if (query) q.set("q", query);
  if (matchCase) q.set("case", "1");
  if (archived) q.set("archived", "1");
  const text = q.toString();
  return `#/series/${encodeURIComponent(seriesId)}/search${text ? `?${text}` : ""}`;
}

export function seriesTimelineHash({ seriesId, archived }: SeriesTimelineRoute): string {
  return `#/series/${encodeURIComponent(seriesId)}/timeline${archived ? "?archived=1" : ""}`;
}

/**
 * Open a novel at a chapter with a passage in it selected: the copy numbered `occurrence`
 * (from 0) when it appears more than once. The first copy needs no `nth`.
 */
export function chapterFindHash(projectId: string, chapterId: string, text: string, occurrence = 0): string {
  const params = new URLSearchParams({ find: text });
  if (occurrence > 0) params.set("nth", String(occurrence));
  return `#/p/${projectId}/${chapterId}?${params}`;
}

export function navigate(projectId?: string, chapterId?: string, replace = false) {
  const hash = projectId ? `#/p/${projectId}${chapterId ? `/${chapterId}` : ""}` : "#/";
  if (replace) {
    history.replaceState(null, "", hash);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  } else {
    window.location.hash = hash;
  }
}

/** The page a route opens, as far as edits in it go: a novel, or a series guide at the entry it opened with. */
const editingIn = ({ projectId, seriesGuide }: Route) =>
  projectId ?? (seriesGuide && `${seriesGuide.seriesId}/guide/${seriesGuide.entryId ?? ""}`);

export function useRoute(): Route {
  const currentRoute = () => parseRoute(window.location.pathname, window.location.hash);
  const [route, setRoute] = useState(currentRoute);
  const shown = useRef({ page: editingIn(route), hash: window.location.hash });
  useEffect(() => {
    const onChange = () => {
      const next = currentRoute();
      // Leaving the novel or series guide closes whatever is being edited in it. Staying puts its address back; a new
      // entry, as the browser's Back would otherwise have lost the page it was going to.
      if (editingIn(next) !== shown.current.page && !mayLeave()) {
        history.pushState(null, "", shown.current.hash || "#/");
        return;
      }
      shown.current = { page: editingIn(next), hash: window.location.hash };
      setRoute(next);
    };
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return route;
}

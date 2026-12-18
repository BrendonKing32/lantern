import { useEffect, useState } from "react";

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

export function navigate(projectId?: string, chapterId?: string, replace = false) {
  const hash = projectId ? `#/p/${projectId}${chapterId ? `/${chapterId}` : ""}` : "#/";
  if (replace) {
    history.replaceState(null, "", hash);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  } else {
    window.location.hash = hash;
  }
}

export function useRoute(): Route {
  const currentRoute = () => parseRoute(window.location.pathname, window.location.hash);
  const [route, setRoute] = useState(currentRoute);
  useEffect(() => {
    const onChange = () => setRoute(currentRoute());
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return route;
}

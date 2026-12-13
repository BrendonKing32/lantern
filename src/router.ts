import { useEffect, useState } from "react";

export interface Route {
  projectId?: string;
  chapterId?: string;
  /** A Story Guide entry or scene card to open once, such as one just captured from the shelf. */
  open?: OpenItem;
  shareToken?: string;
  changelog?: boolean;
  themes?: boolean;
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
  const open = hash.match(/^#\/p\/([^/]+)\/(guide|scenes)\/([^/]+)\/?$/);
  if (open) return { projectId: open[1], open: { view: open[2] === "guide" ? "bible" : "scenes", id: decodeURIComponent(open[3]) } };
  const m = hash.match(/^#\/p\/([^/]+)(?:\/([^/]+))?/);
  return m ? { projectId: m[1], chapterId: m[2] } : {};
}

/** Open a novel at its Story Guide or Scenes with one entry or card selected. */
export function openItem(projectId: string, item: OpenItem) {
  window.location.hash = `#/p/${projectId}/${OPEN_SEGMENT[item.view]}/${encodeURIComponent(item.id)}`;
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

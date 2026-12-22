import { useEffect, useRef } from "react";
import type { View } from "./views";

/** The panels that belong to one chapter and can be asked for before it opens. */
type ChapterPanel = "history" | "notes";

/**
 * Open a chapter in Write with a panel showing: Notes from Analytics, or History from AI changes.
 * The request is used once, when the route reaches the chapter, or dropped if the writer goes
 * elsewhere.
 *
 * Call it after the novel view's effect that closes these panels when the chapter changes, so that
 * opening wins.
 */
export function usePanelRequest(
  view: View,
  routeChapterId: string | undefined,
  selectedId: string | undefined,
  open: (panel: ChapterPanel) => void,
) {
  const pendingPanel = useRef<{ chapterId: string; panel: ChapterPanel } | null>(null);
  useEffect(() => {
    // One try only: once the route reaches the chapter (or the writer leaves), the request is used up,
    // so the panel can't open later on its own.
    const pending = pendingPanel.current;
    if (!pending) return;
    if (view !== "write") { pendingPanel.current = null; return; }
    if (routeChapterId !== pending.chapterId) return; // The hash route updates a render after the view.
    pendingPanel.current = null;
    if (selectedId === pending.chapterId) open(pending.panel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, routeChapterId, selectedId]);
  /**
   * Ask for a panel on this chapter, before opening it. If it's already showing in Write, nothing
   * will change to answer the request, so open the panel directly instead.
   */
  return (chapterId: string, panel: ChapterPanel) => { pendingPanel.current = { chapterId, panel }; };
}

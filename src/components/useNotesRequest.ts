import { useEffect, useRef } from "react";
import type { View } from "./views";

/**
 * Analytics' "open notes" action: open a chapter in Write with its Notes showing. The request is
 * used once, when the route reaches the chapter, or dropped if the writer goes elsewhere.
 *
 * Call it after the novel view's effect that closes Notes when the chapter changes, so that
 * opening wins.
 */
export function useNotesRequest(
  view: View,
  routeChapterId: string | undefined,
  selectedId: string | undefined,
  openNotes: () => void,
) {
  const pendingNotesChapter = useRef<string | null>(null);
  useEffect(() => {
    // One try only: once the route reaches the chapter (or the writer leaves), the request is used up,
    // so Notes can't open later on its own.
    const pending = pendingNotesChapter.current;
    if (!pending) return;
    if (view !== "write") { pendingNotesChapter.current = null; return; }
    if (routeChapterId !== pending) return; // The hash route updates a render after the view.
    pendingNotesChapter.current = null;
    if (selectedId === pending) openNotes();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, routeChapterId, selectedId]);
  /** Ask for Notes on this chapter, before opening it. */
  return (chapterId: string) => { pendingNotesChapter.current = chapterId; };
}

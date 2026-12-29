import { useCallback, useEffect, useState } from "react";

/** What's open beside the page: History, Notes, Check, Cuts, a link's card or a scene's card. */
export type DeskPanel =
  | { kind: "history" } | { kind: "notes" } | { kind: "check" }
  | { kind: "cuts"; /** What Search found there. */ find?: { term: string; id: string } }
  | { kind: "link"; name: string; /** Reached by a relationship, which points to an entry, not a name. */ entryId?: string } | { kind: "scene"; id: string }
  | null;

type OpenPanel = NonNullable<DeskPanel>;
/** The panels with a button of their own under Tools. */
export type ToolPanel = "history" | "notes" | "check" | "cuts";

/**
 * The one panel open beside the page. Opening one replaces whichever was there.
 *
 * Call it before `usePanelRequest`: both act when the chapter changes, and Notes or History asked
 * for from elsewhere must open after this has closed the last chapter's.
 */
export function useDeskPanel(chapterId: string | undefined) {
  const [panel, setPanel] = useState<DeskPanel>(null);
  const openPanel = useCallback((next: OpenPanel) => setPanel(next), []);
  const togglePanel = useCallback(
    (kind: ToolPanel) => setPanel((now) => (now?.kind === kind ? null : { kind })),
    [],
  );
  /**
   * Close whatever is open. With a kind, close only that one: a panel that finishes something
   * after another has replaced it leaves the new one alone.
   */
  const closePanel = useCallback(
    (kind?: OpenPanel["kind"]) => setPanel((now) => (kind === undefined || now?.kind === kind ? null : now)),
    [],
  );

  // History, Notes and a scene's card belong to one chapter. Check follows the writer between
  // chapters, Cuts are the whole novel's, and a link's card is about the story guide.
  useEffect(
    () => setPanel((now) => (now?.kind === "history" || now?.kind === "notes" || now?.kind === "scene" ? null : now)),
    [chapterId],
  );

  return { panel, openPanel, togglePanel, closePanel };
}

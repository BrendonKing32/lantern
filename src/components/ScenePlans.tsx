import { useCallback, useState, type ReactNode } from "react";
import type { SceneListing } from "./useScenePlans";
import type { ChapterMeta } from "../../shared/types";
import { mayLeave } from "../leaveGuard";
import { ThreadGrid } from "./ThreadGrid";
import { ThreadManager, type ThreadActions } from "./ThreadManager";

interface Props extends ThreadActions {
  listing: Pick<SceneListing, "scenes" | "placeholders" | "threads" | "threadsFailed">;
  chapters: ChapterMeta[];
  offline: boolean;
  /** The card the board shows as selected. */
  selectedId: string | null;
  onSelect: (sceneId: string) => void;
  /** The thread a search result opened: By thread starts on, with Threads open. */
  foundThread?: string;
  /** The board of cards, shown unless By thread is on. */
  children: ReactNode;
}

/** Scenes and its second look, By thread. Like Timeline's By point of view, it starts off each time the view opens. */
export function ScenePlans({ listing, chapters, offline, selectedId, onSelect, foundThread, children, ...actions }: Props) {
  const [byThread, setByThread] = useState(foundThread !== undefined);
  // A card asked for from elsewhere, such as one just captured, is on the board.
  const [shownId, setShownId] = useState(selectedId);
  if (shownId !== selectedId) {
    setShownId(selectedId);
    setByThread(false);
  }
  const openCard = useCallback((sceneId: string) => {
    if (!mayLeave()) return;
    onSelect(sceneId);
    setByThread(false);
  }, [onSelect]);

  return <>
    <header className="scene-plans-head view-page view-head">
      <h2 className="view-title">Scenes</h2>
      <button type="button" className="btn btn-quiet" aria-pressed={byThread} onClick={() => { if (mayLeave()) setByThread(!byThread); }}>By thread</button>
    </header>
    {byThread ? <ThreadsLook listing={listing} chapters={chapters} offline={offline} foundThread={foundThread} onCard={openCard} {...actions} /> : children}
  </>;
}

function ThreadsLook({ listing: { scenes, placeholders, threads, threadsFailed }, chapters, offline, foundThread, onCard, ...actions }:
  Omit<Props, "selectedId" | "onSelect" | "children"> & { onCard: (sceneId: string) => void }) {
  return (
    <section className="thread-view view-page" aria-label="Scenes by thread">
      {offline && <p className="board-hint">Offline: showing the threads and scene cards kept on this device. Reconnect to change threads.</p>}
      {threads ? <>
        <ThreadManager threads={threads} scenes={scenes ?? []} offline={offline} foundId={foundThread} {...actions} />
        {threads.length > 0 && <ThreadGrid threads={threads} scenes={scenes ?? []} placeholders={placeholders} chapters={chapters} onCard={onCard} />}
      </> : !threadsFailed ? <p>Loading threads…</p>
        : offline ? <p>This novel's threads aren't kept on this device yet. Reconnect and open Scenes again to see them.</p>
          : <p role="alert">Threads didn't load. Close Scenes and open it again.</p>}
    </section>
  );
}

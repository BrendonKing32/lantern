import { useCallback, useState, type ReactNode } from "react";
import type { SceneListing } from "./useScenePlans";
import type { ChapterMeta } from "../../shared/types";
import { mayLeave } from "../leaveGuard";
import { PayoffList, type PayoffActions } from "./PayoffList";
import { ThreadGrid } from "./ThreadGrid";
import { ThreadManager, type ThreadActions } from "./ThreadManager";

interface Props extends ThreadActions, PayoffActions {
  listing: Pick<SceneListing, "scenes" | "placeholders" | "threads" | "threadsFailed" | "payoffs" | "payoffsFailed">;
  chapters: ChapterMeta[];
  /** The chapter open in Write. */
  openChapterId?: string;
  offline: boolean;
  /** The card the board shows as selected. */
  selectedId: string | null;
  onSelect: (sceneId: string) => void;
  /** The thread a search result opened: By thread starts on, with Threads open. */
  foundThread?: string;
  /** The board of cards, shown unless By thread or Payoffs is on. */
  children: ReactNode;
}

/** Scenes and its other looks, By thread and Payoffs. Like Timeline's By point of view, they start off each time the view opens. */
export function ScenePlans({ listing, chapters, openChapterId, offline, selectedId, onSelect, foundThread, children, onEditPayoff, onDeletePayoff, ...threadActions }: Props) {
  const [look, setLook] = useState<"threads" | "payoffs" | null>(foundThread === undefined ? null : "threads");
  // A card asked for from elsewhere, such as one just captured, is on the board.
  const [shownId, setShownId] = useState(selectedId);
  if (shownId !== selectedId) {
    setShownId(selectedId);
    setLook(null);
  }
  const openCard = useCallback((sceneId: string) => {
    if (!mayLeave()) return;
    onSelect(sceneId);
    setLook(null);
  }, [onSelect]);
  const toggle = (name: "threads" | "payoffs", label: string) => (
    <button type="button" className="btn btn-quiet" aria-pressed={look === name} onClick={() => { if (mayLeave()) setLook(look === name ? null : name); }}>{label}</button>
  );

  return <>
    <header className="scene-plans-head view-page view-head">
      <h2 className="view-title">Scenes</h2>
      <div>{toggle("threads", "By thread")}{toggle("payoffs", "Payoffs")}</div>
    </header>
    {look === "threads" ? <ThreadsLook listing={listing} chapters={chapters} offline={offline} foundThread={foundThread} onCard={openCard} {...threadActions} />
      : look === "payoffs" ? (
        <PayoffsLook listing={listing} chapters={chapters} openChapterId={openChapterId} offline={offline} onCard={openCard}
          onEditPayoff={onEditPayoff} onDeletePayoff={onDeletePayoff} />
      ) : children}
  </>;
}

type LookProps = Pick<Props, "listing" | "chapters" | "offline"> & { onCard: (sceneId: string) => void };

function PayoffsLook({ listing: { scenes, placeholders, payoffs, payoffsFailed }, offline, ...rest }: LookProps & PayoffActions & Pick<Props, "openChapterId">) {
  return (
    <section className="thread-view view-page" aria-label="Plants and payoffs">
      {offline && <p className="board-hint">Offline: showing the plants, payoffs and scene cards kept on this device. Reconnect to change them.</p>}
      {payoffs ? <PayoffList payoffs={payoffs} scenes={scenes ?? []} placeholders={placeholders} offline={offline} {...rest} />
        : !payoffsFailed ? <p>Loading plants and payoffs…</p>
          : offline ? <p>This novel's plants and payoffs aren't kept on this device yet. Reconnect and open Scenes again to see them.</p>
            : <p role="alert">Plants and payoffs didn't load. Close Scenes and open it again.</p>}
    </section>
  );
}

function ThreadsLook({ listing: { scenes, placeholders, threads, threadsFailed }, chapters, offline, foundThread, onCard, ...actions }:
  LookProps & ThreadActions & Pick<Props, "foundThread">) {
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

import { useEffect, useRef, useState } from "react";
import { BIBLE_KINDS, type Attachment, type BibleEntry, type BibleKind, type GuideEntry, type SeriesEntry } from "../../shared/types";
import { isSeriesEntry } from "../../shared/wikilinks";
import { KIND_ONE } from "./BibleView";
import { EntryPeekBody, type PeekRelated } from "./EntryPeekBody";

interface Props {
  name: string;
  /** The novel's own entry for the name, else its series' entry, else none. */
  entry: GuideEntry | null;
  /** The series the novel is in, to name where a series entry comes from. */
  seriesTitle?: string;
  offline: boolean;
  /** The entry's attachments, in position order, from the project view's list. */
  attachments?: Attachment[];
  /** How the guide's entries relate. Choosing a name shows that entry here. */
  related?: PeekRelated;
  onEdit: (entry: BibleEntry) => void;
  /** Series entries are edited in the series guide, not the novel's. */
  onEditSeries?: (entry: SeriesEntry) => void;
  onCreate: (name: string, kind: BibleKind) => Promise<void>;
  /** Move the entry to the reference pane. Left out where the pane doesn't fit. */
  onKeepOpen?: (entry: GuideEntry) => void;
  onClose: () => void;
}

/** The story guide entry behind a [[link]], shown beside the page while writing. */
export function LinkPeek({ name, entry, seriesTitle, offline, attachments = [], related, onEdit, onEditSeries, onCreate, onKeepOpen, onClose }: Props) {
  const [kind, setKind] = useState<BibleKind>("character");
  const [busy, setBusy] = useState(false);
  const [viewing, setViewing] = useState<string | null>(null);
  const fromSeries = entry && isSeriesEntry(entry) ? entry : null;
  const card = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  // The name chosen goes with the entry it was on: start the next one at its top, with the keyboard in it.
  const shown = useRef(entry?.id);
  const followed = useRef(false);
  useEffect(() => {
    if (shown.current === entry?.id) return;
    shown.current = entry?.id;
    if (body.current) body.current.scrollTop = 0;
    if (followed.current) card.current?.focus({ preventScroll: true });
    followed.current = false;
  }, [entry?.id]);
  const edit = () => {
    if (!entry) return;
    if (isSeriesEntry(entry)) onEditSeries?.(entry);
    else onEdit(entry);
  };

  useEffect(() => {
    if (viewing) return; // Esc closes the viewer first.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, viewing]);

  return (
    <aside
      ref={card}
      tabIndex={-1}
      className="history peek"
      aria-label={entry ? `${fromSeries ? "Series Story Guide" : "Story Guide"}: ${entry.name}` : `No entry for ${name}`}
    >
      <header className="history-head">
        <h2 className="history-title">{entry ? KIND_ONE[entry.kind] : "Story Guide"}</h2>
        <span className="desk-spacer" />
        <button className="icon-btn" aria-label="Close" title="Close (Esc)" onClick={onClose}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
        </button>
      </header>
      <div ref={body} className="history-body">
        {entry ? (
          <>
            <EntryPeekBody
              entry={entry}
              seriesTitle={seriesTitle}
              attachments={attachments}
              viewing={viewing}
              onViewing={setViewing}
              onEdit={edit}
              related={related && { ...related, onShowEntry: (id) => { followed.current = true; related.onShowEntry(id); } }}
            />
            {fromSeries ? (
              onEditSeries && (
                <button className="btn btn-lamp" onClick={edit}>
                  Edit in the series guide
                </button>
              )
            ) : (
              <button className="btn btn-lamp" onClick={edit}>
                Edit in the story guide
              </button>
            )}
            {onKeepOpen && (
              <button className="btn peek-keep" onClick={() => onKeepOpen(entry)}>
                Keep open beside the page
              </button>
            )}
          </>
        ) : (
          <>
            <h3 className="peek-name">{name}</h3>
            <p className="history-note">There's no story guide entry called “{name}” yet.</p>
            {offline ? (
              <p className="history-note">Connect to the internet to add it.</p>
            ) : (
              <div className="peek-create">
                <select value={kind} onChange={(e) => setKind(e.target.value as BibleKind)} aria-label="Kind">
                  {BIBLE_KINDS.map((k) => (
                    <option key={k} value={k}>
                      {KIND_ONE[k]}
                    </option>
                  ))}
                </select>
                <button
                  className="btn btn-lamp"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      await onCreate(name, kind);
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  Add “{name}”
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </aside>
  );
}

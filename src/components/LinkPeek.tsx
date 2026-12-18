import { useEffect, useState } from "react";
import { BIBLE_KINDS, type Attachment, type BibleEntry, type BibleKind, type GuideEntry, type SeriesEntry } from "../../shared/types";
import { isSeriesEntry } from "../../shared/wikilinks";
import { KIND_ONE } from "./BibleView";
import { attachmentThumbUrl, attachmentUrl } from "../api";
import { describeAttachment, peekAttachments } from "../attachments";
import { AttachmentViewer } from "./AttachmentViewer";

interface Props {
  name: string;
  /** The novel's own entry for the name, else its series' entry, else none. */
  entry: GuideEntry | null;
  /** The series the novel is in, to name where a series entry comes from. */
  seriesTitle?: string;
  offline: boolean;
  /** The entry's attachments, in position order, from the project view's list. */
  attachments?: Attachment[];
  onEdit: (entry: BibleEntry) => void;
  /** Series entries are edited in the series guide, not the novel's. */
  onEditSeries?: (entry: SeriesEntry) => void;
  onCreate: (name: string, kind: BibleKind) => Promise<void>;
  onClose: () => void;
}

/** The story guide entry behind a [[link]], shown beside the page while writing. */
export function LinkPeek({ name, entry, seriesTitle, offline, attachments = [], onEdit, onEditSeries, onCreate, onClose }: Props) {
  const [kind, setKind] = useState<BibleKind>("character");
  const [busy, setBusy] = useState(false);
  const [viewing, setViewing] = useState<string | null>(null);
  const shown = peekAttachments(attachments);
  const fromSeries = entry && isSeriesEntry(entry) ? entry : null;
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
      <div className="history-body">
        {entry ? (
          <>
            <h3 className="peek-name">{entry.name}</h3>
            {fromSeries && (
              <p className="peek-series">From the series{seriesTitle ? ` “${seriesTitle}”` : ""} Story Guide</p>
            )}
            {entry.aliases.length > 0 && <p className="peek-aka">Also called {entry.aliases.join(", ")}</p>}
            <div className="peek-body">{entry.body.trim() || <span className="peek-empty">No notes yet.</span>}</div>
            {shown.images.length > 0 && (
              <ul className="peek-images" aria-label="Images">
                {shown.images.map((a) => (
                  <li key={a.id}>
                    <button type="button" className="attachment-open" onClick={() => setViewing(a.id)} title={describeAttachment(a)}>
                      <img src={a.has_thumb ? attachmentThumbUrl(a.id) : attachmentUrl(a.id)} alt={describeAttachment(a)} loading="lazy" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {shown.more > 0 && (
              <button type="button" className="btn btn-quiet peek-more" onClick={edit}>
                and {shown.more} more
              </button>
            )}
            {shown.pdfs.length > 0 && (
              <ul className="peek-pdfs" aria-label="Documents">
                {shown.pdfs.map((a) => (
                  <li key={a.id}>
                    <a href={attachmentUrl(a.id)} target="_blank" rel="noopener" title="Opens in a new tab">
                      {a.name}
                    </a>
                  </li>
                ))}
              </ul>
            )}
            {viewing && (
              <AttachmentViewer
                attachments={attachments.filter((a) => a.kind === "image")}
                startId={viewing}
                onClose={() => setViewing(null)}
              />
            )}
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

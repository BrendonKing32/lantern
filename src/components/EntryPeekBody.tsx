import type { ChapterPlaces } from "../../shared/relationships";
import type { Attachment, EntryRelationship, GuideEntry } from "../../shared/types";
import { isSeriesEntry } from "../../shared/wikilinks";
import { attachmentThumbUrl, attachmentUrl } from "../api";
import { describeAttachment, peekAttachments } from "../attachments";
import { AttachmentViewer } from "./AttachmentViewer";
import { PeekRelationships } from "./Relationships";

interface Props {
  entry: GuideEntry;
  /** The series the novel is in, to name where a series entry comes from. */
  seriesTitle?: string;
  /** The entry's attachments, in position order. */
  attachments: Attachment[];
  /** The image open at full size, or null. */
  viewing: string | null;
  onViewing: (id: string | null) => void;
  /** Open the entry where it's edited, which shows all of its attachments. */
  onEdit: () => void;
  /** How the guide's entries relate, and what following one does. Left out, none are shown. */
  related?: PeekRelated;
}

export interface PeekRelated {
  relationships: EntryRelationship[];
  entries: GuideEntry[];
  /** The novel's chapters, to say when each relationship holds. */
  chapters: ChapterPlaces;
  /** The chapter open in Write: what holds there comes first. */
  openChapterId?: string;
  /** Show another entry in this one's place. */
  onShowEntry: (id: string) => void;
  /** Open an entry in the novel's Story Guide, a series entry's card included. */
  onOpenEntry: (id: string) => void;
}

/** A guide entry to read: its names, notes, pictures and PDFs. For the link peek and the reference pane. */
export function EntryPeekBody({ entry, seriesTitle, attachments, viewing, onViewing, onEdit, related }: Props) {
  const shown = peekAttachments(attachments);
  return (
    <>
      <h3 className="peek-name">{entry.name}</h3>
      {isSeriesEntry(entry) && (
        <p className="peek-series">From the series{seriesTitle ? ` “${seriesTitle}”` : ""} Story Guide</p>
      )}
      {entry.aliases.length > 0 && <p className="peek-aka">Also called {entry.aliases.join(", ")}</p>}
      <div className="peek-body">{entry.body.trim() || <span className="peek-empty">No notes yet.</span>}</div>
      {related && (
        <PeekRelationships
          entryId={entry.id}
          relationships={related.relationships}
          entries={related.entries}
          chapters={related.chapters}
          openChapterId={related.openChapterId}
          onShow={related.onShowEntry}
          onMore={() => related.onOpenEntry(entry.id)}
        />
      )}
      {shown.images.length > 0 && (
        <ul className="peek-images" aria-label="Images">
          {shown.images.map((a) => (
            <li key={a.id}>
              <button type="button" className="attachment-open" onClick={() => onViewing(a.id)} title={describeAttachment(a)}>
                <img src={a.has_thumb ? attachmentThumbUrl(a.id) : attachmentUrl(a.id)} alt={describeAttachment(a)} loading="lazy" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {shown.more > 0 && (
        <button type="button" className="btn btn-quiet peek-more" onClick={onEdit}>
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
          onClose={() => onViewing(null)}
        />
      )}
    </>
  );
}

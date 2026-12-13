import { useEffect, useRef, useState } from "react";
import type { Attachment } from "../../shared/types";
import { attachmentUrl } from "../api";
import { describeAttachment, stepIndex } from "../attachments";

interface Props {
  /** The owner's attachments, in position order. */
  attachments: Attachment[];
  startId: string;
  onClose: () => void;
}

/** One owner's attachments at full size, over the page. */
export function AttachmentViewer({ attachments, startId, onClose }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [index, setIndex] = useState(() => Math.max(0, attachments.findIndex((a) => a.id === startId)));
  const current = attachments[Math.min(index, attachments.length - 1)];

  useEffect(() => {
    // Focus goes back to whatever opened the viewer (a tile or a thumbnail).
    const opener = document.activeElement as HTMLElement | null;
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => opener?.focus?.();
  }, []);

  if (!current) return null;
  const step = (n: -1 | 1) => setIndex((i) => stepIndex(i, attachments.length, n));

  return (
    <dialog
      ref={ref}
      className="attachment-viewer"
      aria-label={describeAttachment(current)}
      onClose={onClose}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onKeyDown={(e) => {
        // Keep Esc and the arrows here, so panels underneath don't close or move too.
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          e.stopPropagation();
          step(e.key === "ArrowLeft" ? -1 : 1);
        }
      }}
    >
      <div className="attachment-viewer-body">
        {current.kind === "image" ? (
          <img className="attachment-viewer-image" src={attachmentUrl(current.id)} alt={describeAttachment(current)} />
        ) : (
          <p className="attachment-viewer-pdf">
            <a href={attachmentUrl(current.id)} target="_blank" rel="noopener" title="Opens in a new tab">
              Open {current.name}
            </a>
          </p>
        )}
        <p className="attachment-viewer-caption">
          {current.caption.trim() && <span>{current.caption}</span>}
          <span className="attachment-viewer-name">{current.name}</span>
        </p>
      </div>
      <div className="attachment-viewer-actions">
        <button className="btn btn-quiet" disabled={index === 0} onClick={() => step(-1)}>
          Previous
        </button>
        <span className="attachment-viewer-count">
          {index + 1} of {attachments.length}
        </span>
        <button className="btn btn-quiet" disabled={index >= attachments.length - 1} onClick={() => step(1)}>
          Next
        </button>
        <span className="desk-spacer" />
        <a className="btn btn-quiet" href={`${attachmentUrl(current.id)}?download=1`} download={current.name}>
          Download
        </a>
        <button className="btn btn-lamp" autoFocus onClick={onClose}>
          Close
        </button>
      </div>
    </dialog>
  );
}

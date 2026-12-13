import { useEffect, useRef, useState } from "react";
import type { Attachment, AttachmentUsage } from "../../shared/types";
import { api, attachmentThumbUrl, attachmentUrl, describeError } from "../api";
import { makeThumbnail } from "../attachmentThumb";
import {
  ATTACH_ACCEPT,
  OFFLINE_ATTACHMENTS,
  countLabel,
  describeAttachment,
  formatBytes,
  moveAttachment,
  privacyLine,
  type AttachmentOwner,
} from "../attachments";
import { AttachmentViewer } from "./AttachmentViewer";

interface Props {
  projectId: string;
  owner: AttachmentOwner;
  /** This owner's attachments, in position order. */
  attachments: Attachment[];
  offline: boolean;
  onChange: (next: Attachment[]) => void;
}

/** A file on its way up, or one the Worker refused. */
interface Pending {
  key: number;
  name: string;
  error: string | null;
}

/** The glyph on a PDF tile and on cards with only PDFs. */
export function PaperclipIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" className="paperclip">
      <path d="M10.5 4.5 5.8 9.2a1.4 1.4 0 0 0 2 2l5-5a2.8 2.8 0 0 0-4-4l-5 5a4.2 4.2 0 0 0 6 6l4.2-4.2" />
    </svg>
  );
}

/** A paperclip and a number, for lists and cards; read out as "3 attachments". */
export function AttachmentCount({ count }: { count: number }) {
  return (
    <span className="attachment-count" role="img" aria-label={countLabel(count)} title={countLabel(count)}>
      <PaperclipIcon />
      <span aria-hidden="true">{count}</span>
    </span>
  );
}

function DocumentIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="attachment-doc">
      <path d="M6 2.5h8l4.5 4.5v14.5H6z M14 2.5V7h4.5 M8.5 12h7 M8.5 15h7 M8.5 18h4" />
    </svg>
  );
}

/** Attach, caption, reorder and remove the images and PDFs on one entry or card. */
export function AttachmentStrip({ projectId, owner, attachments, offline, onChange }: Props) {
  const [pending, setPending] = useState<Pending[]>([]);
  const [usage, setUsage] = useState<AttachmentUsage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const latest = useRef(attachments);
  latest.current = attachments;
  const nextKey = useRef(0);
  const ownerKey = "entry_id" in owner ? owner.entry_id : owner.scene_id;

  const refreshUsage = () => {
    api.attachmentUsage().then(setUsage, () => {});
  };
  useEffect(() => {
    if (!offline) refreshUsage();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offline, ownerKey]);

  /** Upload files one at a time, in the order chosen. */
  const upload = async (files: File[]) => {
    if (offline || !files.length) return;
    setError(null);
    const queued = files.map((file) => ({ file, key: nextKey.current++ }));
    setPending((list) => [...list, ...queued.map(({ file, key }) => ({ key, name: file.name, error: null }))]);
    for (const { file, key } of queued) {
      try {
        const made = file.type === "application/pdf" ? null : await makeThumbnail(file);
        const added = await api.uploadAttachment(
          projectId,
          owner,
          file,
          made?.thumb,
          made ? { width: made.width, height: made.height } : undefined,
        );
        latest.current = [...latest.current, added];
        onChange(latest.current);
        setPending((list) => list.filter((p) => p.key !== key));
      } catch (err) {
        setPending((list) => list.map((p) => (p.key === key ? { ...p, error: describeError(err) } : p)));
      }
    }
    refreshUsage();
  };

  const run = async (action: () => Promise<void>) => {
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(describeError(err));
    }
  };

  const editCaption = (a: Attachment) => {
    const caption = prompt(`Caption for “${a.name}”`, a.caption);
    if (caption === null || caption.trim() === a.caption) return;
    void run(async () => {
      const saved = await api.updateAttachment(a.id, caption.trim().slice(0, 200));
      onChange(latest.current.map((x) => (x.id === saved.id ? saved : x)));
    });
  };

  const move = (a: Attachment, step: -1 | 1) => {
    const next = moveAttachment(latest.current, a.id, step);
    if (!next) return;
    void run(async () => {
      await api.reorderAttachments(owner, next.map((x) => x.id));
      onChange(next);
    });
  };

  const remove = (a: Attachment) => {
    if (!confirm(`Remove ‘${a.name}’? It can't be restored.`)) return;
    void run(async () => {
      await api.deleteAttachment(a.id);
      onChange(latest.current.filter((x) => x.id !== a.id));
      refreshUsage();
    });
  };

  const open = (a: Attachment) => {
    if (a.kind === "pdf") window.open(attachmentUrl(a.id), "_blank", "noopener");
    else setViewing(a.id);
  };

  const images = attachments.filter((a) => a.kind === "image");

  return (
    <div
      className={`attachment-strip${dragOver ? " is-drop" : ""}`}
      onDragOver={(e) => {
        if (offline || !e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        setDragOver(false);
        if (offline || !e.dataTransfer.files.length) return;
        e.preventDefault();
        void upload([...e.dataTransfer.files]);
      }}
    >
      <ul className="attachment-tiles" aria-label="Attachments">
        {attachments.map((a, i) => (
          <li key={a.id} className={`attachment-tile attachment-${a.kind}`}>
            <button
              type="button"
              className="attachment-open"
              onClick={() => open(a)}
              title={a.kind === "pdf" ? "Opens in a new tab" : describeAttachment(a)}
            >
              {a.kind === "image" ? (
                <img src={a.has_thumb ? attachmentThumbUrl(a.id) : attachmentUrl(a.id)} alt={describeAttachment(a)} loading="lazy" />
              ) : (
                <>
                  <DocumentIcon />
                  <span className="attachment-name">{a.name}</span>
                  <span className="attachment-size">{formatBytes(a.bytes)}</span>
                </>
              )}
            </button>
            {a.caption.trim() && a.kind === "image" && <span className="attachment-caption">{a.caption}</span>}
            <details className="chapter-actions attachment-menu">
              <summary className="icon-btn" aria-label={`Actions for ${a.name}`} title={`Actions for ${a.name}`}>
                <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="3" cy="8" r=".75" /><circle cx="8" cy="8" r=".75" /><circle cx="13" cy="8" r=".75" /></svg>
              </summary>
              <div
                className="chapter-actions-menu"
                onClick={(e) => (e.currentTarget.parentElement as HTMLDetailsElement).removeAttribute("open")}
              >
                <button type="button" disabled={offline} title={offline ? OFFLINE_ATTACHMENTS : undefined} onClick={() => editCaption(a)}>
                  Edit caption
                </button>
                <button type="button" disabled={offline || i === 0} onClick={() => move(a, -1)}>
                  Move left
                </button>
                <button type="button" disabled={offline || i === attachments.length - 1} onClick={() => move(a, 1)}>
                  Move right
                </button>
                <a className="attachment-menu-link" href={`${attachmentUrl(a.id)}?download=1`} download={a.name}>
                  Download
                </a>
                <button type="button" disabled={offline} onClick={() => remove(a)}>
                  Remove…
                </button>
              </div>
            </details>
          </li>
        ))}
        {pending.map((p) => (
          <li key={`pending-${p.key}`} className={`attachment-tile attachment-pending${p.error ? " is-error" : ""}`}>
            <span className="attachment-name">{p.name}</span>
            {p.error ? (
              <>
                <span className="attachment-refused" role="alert">
                  {p.error}
                </span>
                <button type="button" className="btn btn-quiet" onClick={() => setPending((list) => list.filter((x) => x.key !== p.key))}>
                  Dismiss
                </button>
              </>
            ) : (
              <>
                <progress aria-label={`Uploading ${p.name}`} />
                <span className="attachment-size">Uploading…</span>
              </>
            )}
          </li>
        ))}
      </ul>
      <div className="attachment-bar">
        <button
          type="button"
          className="btn btn-quiet"
          disabled={offline}
          title={offline ? OFFLINE_ATTACHMENTS : "Attach images or PDFs, or drop files here"}
          onClick={() => input.current?.click()}
        >
          Attach
        </button>
        <input
          ref={input}
          type="file"
          hidden
          multiple
          accept={ATTACH_ACCEPT}
          onChange={(e) => {
            const files = [...(e.currentTarget.files ?? [])];
            e.currentTarget.value = "";
            void upload(files);
          }}
        />
        {offline && <span className="attachment-note">{OFFLINE_ATTACHMENTS}</span>}
      </div>
      {error && (
        <p className="attachment-note bible-error" role="alert">
          {error}
        </p>
      )}
      <p className="attachment-note">{privacyLine(usage)}</p>
      {viewing && <AttachmentViewer attachments={images} startId={viewing} onClose={() => setViewing(null)} />}
    </div>
  );
}

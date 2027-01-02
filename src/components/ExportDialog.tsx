import { useEffect, useRef, useState } from "react";
import { MATTER_PAGES, PRINT_TRIMS, type Attachment, type Milestone, type ProjectDetail, type Publication } from "../../shared/types";
import type { ExportFormat } from "../export";
import { api } from "../api";
import { DeferredBoundary } from "../deferred";
import { StyleSheetView } from "../deferredViews";
import type { SpellingsResults } from "../bookHabitsKept";

const AUTHOR_KEY = "lantern:author";

const CHOICES: { id: ExportFormat; name: string; detail: string }[] = [
  { id: "docx", name: "Word (.docx)", detail: "Standard manuscript format, for agents, editors and printing." },
  { id: "epub", name: "EPUB", detail: "An e-book to read on a phone, tablet or e-reader." },
  { id: "pdf", name: "PDF", detail: "A typeset book for reading or printing." },
  { id: "md", name: "Markdown (.zip)", detail: "A file per chapter plus the whole book, as plain text." },
];

function savedAuthor(): string {
  try {
    return localStorage.getItem(AUTHOR_KEY) ?? "";
  } catch {
    return "";
  }
}

interface Props {
  detail: ProjectDetail;
  milestone?: Milestone;
  onClose: () => void;
  /** Open Spellings in Analytics with these results, once this has closed. */
  onDecideSpellings?: (found: Pick<SpellingsResults, "book" | "pairs">) => void;
}

export function ExportDialog({ detail, milestone, onClose, onDecideSpellings }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [styleSheet, setStyleSheet] = useState(false);
  const leaveSheet = useRef<(() => Promise<boolean>) | null>(null);
  const [format, setFormat] = useState<ExportFormat>("docx");
  const [author, setAuthor] = useState(savedAuthor);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [publication, setPublication] = useState<Publication | null>(null);
  const [savedPublication, setSavedPublication] = useState<Publication | null>(null);
  const [covers, setCovers] = useState<Attachment[]>([]);
  const [loading, setLoading] = useState(!milestone);
  const [publicationError, setPublicationError] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [publish, setPublish] = useState(false);
  const publishing = publish && !milestone && (format === "epub" || format === "pdf");
  const dirty = JSON.stringify(publication) !== JSON.stringify(savedPublication);
  useEffect(() => { if (dirty) setNotice(""); }, [dirty, publication]);

  useEffect(() => {
    if (milestone) return;
    let active = true;
    void Promise.all([api.publication(detail.project.id), api.listAttachments(detail.project.id)])
      .then(([value, attachments]) => {
        if (!active) return;
        setPublication(value);
        setSavedPublication(value);
        setCovers(attachments.filter((a) => a.content_type === "image/jpeg" || a.content_type === "image/png"));
      })
      .catch((e: unknown) => {
        if (active) setPublicationError(e instanceof Error ? e.message : "Publication settings could not load. Reconnect and reopen Export.");
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [detail.project.id, milestone]);

  const backToExport = async () => {
    if (leaveSheet.current && !(await leaveSheet.current())) return;
    setStyleSheet(false);
  };
  /** Whether it closed. */
  const close = async (): Promise<boolean> => {
    if (busy) return false;
    if (leaveSheet.current && !(await leaveSheet.current())) return false;
    if (dirty && !window.confirm("Discard unsaved publication pages and settings?")) return false;
    onClose();
    return true;
  };

  const save = async () => {
    if (!publication) return;
    setBusy(true);
    setPublicationError(null);
    setNotice("");
    try {
      const value = await api.savePublication(detail.project.id, publication);
      setPublication(value);
      setSavedPublication(value);
      setNotice("Publication settings saved.");
    } catch (e) {
      setPublicationError(e instanceof Error ? e.message : "Publication settings did not save. Reconnect and try again.");
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);

  const run = async () => {
    if (busy || dirty) return;
    if (publishing && !savedPublication) return;
    setBusy(true);
    setError(null);
    try {
      localStorage.setItem(AUTHOR_KEY, author.trim());
    } catch {
      /* remembering the name is only a convenience */
    }
    try {
      const { exportBook, chapterTexts, milestoneTexts } = await import("../export");
      const texts = milestone ? await milestoneTexts(milestone) : await chapterTexts(detail);
      await exportBook(detail, format, author, texts, milestone?.name, publishing ? savedPublication ?? undefined : undefined);
      onClose();
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "The export didn't work. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog ref={ref} className={`export${styleSheet ? " is-style-sheet" : ""}`} onClose={onClose} onCancel={(e) => { e.preventDefault(); void close(); }} aria-labelledby="export-title">
      {styleSheet ? (
        <DeferredBoundary name="The style sheet" loading="Opening the style sheet…" leave={<button type="button" className="btn" onClick={() => void backToExport()}>Back to Export</button>}>
          <StyleSheetView detail={detail} leaving={leaveSheet} onBack={() => void backToExport()}
            onDecide={(found) => void close().then((closed) => { if (closed) onDecideSpellings?.(found); })} />
        </DeferredBoundary>
      ) : <form
        method="dialog"
        onSubmit={(e) => {
          e.preventDefault();
          void run();
        }}
      >
        <h2 id="export-title">Export “{detail.project.title}”{milestone && ` – ${milestone.name}`}</h2>

        <fieldset className="export-formats">
          <legend>Format</legend>
          {CHOICES.map((c) => (
            <label key={c.id} className={`export-format${format === c.id ? " is-on" : ""}`}>
              <input
                type="radio"
                name="format"
                value={c.id}
                checked={format === c.id}
                disabled={busy}
                onChange={() => setFormat(c.id)}
              />
              <span>
                <span className="export-name">{c.name}</span>
                <span className="export-detail">{c.detail}</span>
              </span>
            </label>
          ))}
        </fieldset>

        {format !== "md" && !publishing && (
          <label className="export-author">
            Author name
            <input value={author} disabled={busy} onChange={(e) => setAuthor(e.target.value)} placeholder="As it should appear on the book" maxLength={120} />
          </label>
        )}

        {!milestone && (format === "epub" || format === "pdf") && (
          <label className="export-format">
            <input type="checkbox" checked={publish} disabled={busy || loading || !savedPublication}
              onChange={(e) => setPublish(e.target.checked)} />
            <span>
              <span className="export-name">Include saved publication pages and settings</span>
              <span className="export-detail">
                {format === "epub" ? "Matter, cover, author, series and language. A selected cover needs a connection."
                  : "Print interior at your saved trim size. Proof it against your printer's requirements."}
              </span>
            </span>
          </label>
        )}

        {!milestone && (
          <details className="publication-settings">
            <summary>Publication pages and settings</summary>
            <p className="export-note">Kept with this novel, outside chapters and word counts. Loading and saving need a connection.</p>
            {loading && <p role="status">Loading publication settings…</p>}
            {publication && (
              <fieldset disabled={busy}>
                <label className="export-author">
                  Publication author
                  <input value={publication.author} maxLength={120} onChange={(e) => setPublication({ ...publication, author: e.target.value })} />
                </label>
                <label className="export-author">
                  Series
                  <input value={publication.series} maxLength={120} onChange={(e) => setPublication({ ...publication, series: e.target.value })} />
                </label>
                <label className="export-author">
                  Language tag
                  <input value={publication.language} maxLength={80} placeholder="en or en-GB" onChange={(e) => setPublication({ ...publication, language: e.target.value })} />
                </label>
                <label className="export-author">
                  Print trim size
                  <select value={publication.trim} onChange={(e) => {
                    const trim = PRINT_TRIMS.find((t) => t.id === e.target.value);
                    if (trim) setPublication({ ...publication, trim: trim.id });
                  }}>
                    {PRINT_TRIMS.map((trim) => <option key={trim.id} value={trim.id}>{trim.label}</option>)}
                  </select>
                </label>
                <label className="export-author">
                  EPUB cover
                  <select value={publication.cover_id ?? ""} onChange={(e) => setPublication({ ...publication, cover_id: e.target.value || null })}>
                    <option value="">No cover</option>
                    {publication.cover_id && !covers.some((cover) => cover.id === publication.cover_id) && (
                      <option value={publication.cover_id}>Selected cover unavailable — choose another</option>
                    )}
                    {covers.map((cover) => <option key={cover.id} value={cover.id}>{cover.name}</option>)}
                  </select>
                </label>
                <p className="export-note">Attach a JPEG or PNG to a Story Guide entry or scene card first. Only the selected cover image will be published, without its private caption. PDF exports are interiors, without a cover.</p>
                <p className="export-note">Each optional page accepts up to 20,000 characters. Empty pages are left out.</p>
                {MATTER_PAGES.map(({ id, label }) => (
                  <label key={id} className="export-author">
                    {label}
                    <textarea rows={4} value={publication[id]} maxLength={20_000}
                      placeholder={id === "title_page" ? "Leave empty for the book title and author" : "Optional markdown page"}
                      onChange={(e) => setPublication({ ...publication, [id]: e.target.value })} />
                  </label>
                ))}
                <button type="button" className="btn btn-lamp" disabled={!dirty} onClick={() => void save()}>
                  {busy ? "Saving…" : "Save publication settings"}
                </button>
                {dirty && <p className="export-note">Unsaved publication changes. Save them before exporting, or close to discard.</p>}
              </fieldset>
            )}
            {publicationError && <p className="export-error" role="alert">{publicationError}</p>}
            <p role="status">{notice}</p>
          </details>
        )}

        {!milestone && (
          <div className="export-sheet">
            <button type="button" className="btn" disabled={busy} onClick={() => setStyleSheet(true)}>Style sheet</button>
            <span className="export-detail">Names, words and your own rules on a page, for a copy editor.</span>
          </div>
        )}

        <p className="export-note">
          {milestone
            ? `Includes all ${milestone.chapter_count} chapters as they were in this milestone.`
            : `Includes all ${detail.chapters.length} chapters in order, with any writing not yet saved.`}
        </p>
        {error && (
          <p className="export-error" role="alert">
            {error}
          </p>
        )}

        <div className="export-actions">
          <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => void close()}>
            Cancel
          </button>
          <button type="submit" className="btn btn-lamp" disabled={busy || dirty || (publishing && !savedPublication)}>
            {busy ? "Exporting…" : "Export"}
          </button>
        </div>
      </form>}
    </dialog>
  );
}

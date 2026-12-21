import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { ImportDialog } from "./ImportDialog";
import { QuickCapture } from "./QuickCapture";
import { captureNovels } from "../quickCapture";
import { ThemePicker } from "./ThemePicker";
import { api, describeError } from "../api";
import { navigate } from "../router";
import { loadSeries, loadShelf } from "../sync";
import { groupShelf } from "../series";
import { NewSeries, ShelfSeries } from "./ShelfSeries";
import { TodayPanel } from "./TodayPanel";
import { ClaudePanel } from "./ClaudePanel";
import { LanternMark } from "./LanternMark";
import { ago } from "../when";
import type { BackupStatus, DeletedProject, ProjectSummary, Series, SubmissionsDue } from "../../shared/types";
import { backupNotice, offsiteNotice } from "../backupStatus";
import { localDay } from "../when";
import { openLockSettings, requestLock } from "../lock";

/** "2 replies overdue · 1 to send", or "" with nothing due. */
export function dueLine(due: SubmissionsDue | undefined): string {
  if (!due) return "";
  return [
    due.overdue ? `${due.overdue} ${due.overdue === 1 ? "reply" : "replies"} overdue` : "",
    due.to_send ? `${due.to_send} to send` : "",
  ].filter(Boolean).join(" · ");
}

const lastEdited = (iso: string) => ago("Edited", iso);

export function ProjectList() {
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [creating, setCreating] = useState(false);
  const [offline, setOffline] = useState(false);
  const [claudeOpen, setClaudeOpen] = useState(false);
  const [deleted, setDeleted] = useState<DeletedProject[]>([]);
  const [due, setDue] = useState<SubmissionsDue[]>([]);
  const [backups, setBackups] = useState<BackupStatus | null>(null);
  const [series, setSeries] = useState<Series[]>([]);
  // Series come from the device too when offline, so the shelf keeps its groups.
  const refreshSeries = () => {
    loadSeries().then(({ data }) => setSeries(data)).catch(() => {});
  };

  useEffect(() => {
    document.documentElement.style.setProperty("--glow", "0.35");
    loadShelf()
      .then(({ data, offline }) => {
        setProjects(data);
        setOffline(offline);
      })
      .catch((e) => setError(describeError(e)));
    // Deleted novels are only listed online; offline the section just stays hidden.
    api.deletedProjects().then(setDeleted).catch(() => {});
    // Submission reminders, online only; offline the line is simply absent.
    api.submissionsDue(localDay()).then(setDue).catch(() => {});
    // How the nightly backups have gone, online only.
    api.backupStatus().then(setBackups).catch(() => {});
    refreshSeries();
  }, []);

  const setArchived = async (p: ProjectSummary, archived: boolean) => {
    try {
      const res = await api.setArchived(p.id, archived);
      setProjects((list) => list && list.map((x) => (x.id === p.id ? { ...x, archived_at: res.archived_at } : x)));
    } catch (err) {
      setError(describeError(err));
    }
  };

  const remove = async (p: ProjectSummary) => {
    if (!confirm(`Delete “${p.title}”? It moves to Deleted at the bottom of the shelf, where you can restore it.`)) return;
    try {
      await api.deleteProject(p.id);
      setProjects((list) => list && list.filter((x) => x.id !== p.id));
      const { id, title, chapter_count, word_count } = p;
      setDeleted((d) => [{ id, title, chapter_count, word_count, deleted_at: new Date().toISOString() }, ...d]);
      refreshSeries();
    } catch (err) {
      setError(describeError(err));
    }
  };

  const restore = async (p: DeletedProject) => {
    try {
      const summary = await api.restoreProject(p.id);
      setDeleted((d) => d.filter((x) => x.id !== p.id));
      setProjects((list) =>
        [summary, ...(list ?? []).filter((x) => x.id !== p.id)].sort((a, b) => b.updated_at.localeCompare(a.updated_at)),
      );
      // A restored novel returns to its place in its series.
      refreshSeries();
    } catch (err) {
      setError(describeError(err));
    }
  };

  const active = projects?.filter((p) => !p.archived_at) ?? [];
  const archived = projects?.filter((p) => p.archived_at) ?? [];
  const shelf = groupShelf(projects ?? [], series);

  const [importOpen, setImportOpen] = useState(false);
  const [captureOpen, setCaptureOpen] = useState(false);
  const [disconnected, setDisconnected] = useState(() => !navigator.onLine);
  useEffect(() => {
    const update = () => setDisconnected(!navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => { window.removeEventListener("online", update); window.removeEventListener("offline", update); };
  }, []);
  // A scene card moves its novel up the shelf; refresh the order (and the saved shelf) after a capture.
  const refreshShelf = () => {
    loadShelf().then(({ data, offline }) => { if (!offline) setProjects(data); }).catch(() => {});
  };

  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (creating) return;
    setCreating(true);
    try {
      const p = await api.createProject(title.trim() || "Untitled novel");
      navigate(p.id);
    } catch (err) {
      setError(describeError(err));
      setCreating(false);
    }
  };

  return (
    <div className="shelf">
      <header className="shelf-head">
        <LanternMark />
        <h1 className="shelf-name">Lantern</h1>
        <span className="desk-spacer" />
        <ThemePicker />
        <a className="btn btn-quiet shelf-changelog-link" href="#/changelog">
          Changelog
        </a>
        {!offline && (
          <button className="btn btn-quiet" onClick={() => setClaudeOpen(true)}>
            Claude
          </button>
        )}
        <button className="btn btn-quiet" title="Cover Lantern until you type your passcode (Ctrl+Alt+L)" onClick={requestLock}>
          Lock
        </button>
      </header>
      {claudeOpen && <ClaudePanel onClose={() => setClaudeOpen(false)} />}

      {!offline && <TodayPanel />}

      {offline && (
        <p className="offline-note">
          You're offline. Novels you've opened on this device are here to read and write in, and your
          words save when you reconnect.
        </p>
      )}

      {error && (
        <p className="shelf-error" role="alert">
          {error}
        </p>
      )}

      {projects && (
        <p className="shelf-capture">
          <button type="button" className="btn" onClick={() => setCaptureOpen(true)}>
            Quick capture
          </button>
          <span className="shelf-capture-hint">A Story Guide note or scene card, straight into a novel.</span>
        </p>
      )}
      {captureOpen && (
        <QuickCapture novels={captureNovels(projects ?? [])} offline={offline || disconnected} onClose={() => setCaptureOpen(false)} onSaved={refreshShelf} />
      )}

      {projects && (
        <ShelfSeries
          groups={shelf.groups}
          projects={projects}
          offline={offline || disconnected}
          onSeries={setSeries}
          onError={setError}
          renderBook={(p, note, tools) => (
            <Book key={p.id} project={p} note={note} tools={tools} due={dueLine(due.find((d) => d.project_id === p.id))} onArchive={() => setArchived(p, true)} onDelete={() => remove(p)} />
          )}
        />
      )}

      {shelf.standalone.length > 0 && (
        <>
          {shelf.groups.length > 0 && <h2 className="series-name series-standalone">Other novels</h2>}
          <ul className="books">
            {shelf.standalone.map((p) => (
              <Book key={p.id} project={p} due={dueLine(due.find((d) => d.project_id === p.id))} onArchive={() => setArchived(p, true)} onDelete={() => remove(p)} />
            ))}
          </ul>
        </>
      )}

      {projects && active.length === 0 && (
        <p className="shelf-empty">
          {archived.length || deleted.length
            ? "Nothing on the shelf right now. Start a new novel, or restore one below."
            : "Nothing on the shelf yet. Name your first novel to begin."}
        </p>
      )}

      {projects && (
        <form className="new-book" onSubmit={create}>
          <label htmlFor="new-title" className="new-book-label">
            {active.length ? "Start another novel" : "Novel title"}
          </label>
          <div className="new-book-row">
            <input
              id="new-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Untitled novel"
              maxLength={200}
            />
            <button className="btn btn-lamp" type="submit" disabled={creating}>
              {creating ? "Creating…" : "Create novel"}
            </button>
          </div>
          {!offline && (
            <button type="button" className="btn btn-quiet new-book-import" onClick={() => setImportOpen(true)}>
              Import a manuscript
            </button>
          )}
        </form>
      )}
      {projects && projects.length > 0 && !offline && (
        <div className="series-start-row">
          <NewSeries offline={disconnected} onSeries={setSeries} onError={setError} />
        </div>
      )}
      {importOpen && (
        <ImportDialog onClose={() => setImportOpen(false)} onImported={(r) => navigate(r.projectId, r.firstChapterId)} />
      )}

      {archived.length > 0 && (
        <details className="archive">
          <summary>Archived ({archived.length})</summary>
          <ul className="books">
            {archived.map((p) => (
              <Book
                key={p.id}
                project={p}
                note={(() => {
                  const place = shelf.placeOf.get(p.id);
                  return place ? `Book ${place.number} of ${place.series.title}` : undefined;
                })()}
                onRestore={() => setArchived(p, false)}
                onDelete={() => remove(p)}
              />
            ))}
          </ul>
        </details>
      )}

      {deleted.length > 0 && (
        <details className="archive">
          <summary>Deleted ({deleted.length})</summary>
          <ul className="books">
            {deleted.map((p) => (
              <li className="book-item" key={p.id}>
                <span className="book book-gone">
                  <span className="book-name">{p.title}</span>
                  <span className="book-meta">
                    {p.word_count.toLocaleString()} words, {p.chapter_count}{" "}
                    {p.chapter_count === 1 ? "chapter" : "chapters"}
                  </span>
                  <span className="book-meta book-edited">{ago("Deleted", p.deleted_at)}</span>
                </span>
                <span className="book-tools">
                  <button className="icon-btn" aria-label={`Restore ${p.title}`} title="Restore to shelf" onClick={() => restore(p)}>
                    <RestoreIcon />
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {!projects && !error && <p className="shelf-empty">Opening your shelf…</p>}

      {backups && !offline && <BackupLine status={backups} />}

      <p className="shelf-lock-settings">
        {!offline && projects && projects.length > 0 && (
          <a
            className="btn btn-quiet"
            href="/api/download"
            download
            title="One zip of every novel: chapters, Story Guide, scenes, notes, letters and attachments"
            onClick={(e) => {
              if (navigator.onLine) return;
              e.preventDefault();
              setError("Downloading needs a connection. Go online and try again.");
            }}
          >
            Download everything
          </a>
        )}
        <button type="button" className="btn btn-quiet" onClick={openLockSettings}>
          Lock settings
        </button>
      </p>
    </div>
  );
}

export function BackupLine({ status }: { status: BackupStatus }) {
  const { warn, text } = backupNotice(status);
  const offsite = offsiteNotice(status);
  return (
    <>
      <p className={warn ? "backup-line backup-warn" : "backup-line"}>{text}</p>
      {offsite && <p className={offsite.warn ? "backup-line backup-offsite backup-warn" : "backup-line backup-offsite"}>{offsite.text}</p>}
    </>
  );
}

interface BookProps {
  project: ProjectSummary;
  /** Submission reminders, opening the novel at Submissions. */
  due?: string;
  onArchive?: () => void;
  onRestore?: () => void;
  onDelete: () => void;
  /** Its place in a series, such as "Book 2". */
  note?: string;
  /** Extra tools, such as moving it within its series. */
  tools?: ReactNode;
}

function Book({ project: p, due, onArchive, onRestore, onDelete, note, tools }: BookProps) {
  return (
    <li className={tools ? "book-item book-item-series" : "book-item"}>
      <a className="book" href={`#/p/${p.id}`}>
        <span className="book-name">{p.title}</span>
        <span className="book-meta">
          {note && <>{note} · </>}
          {p.word_count.toLocaleString()} words, {p.chapter_count}{" "}
          {p.chapter_count === 1 ? "chapter" : "chapters"}
        </span>
        <span className="book-meta book-edited">{lastEdited(p.updated_at)}</span>
        {due && (
          <span
            className="book-due"
            onClick={() => {
              try {
                sessionStorage.setItem(`lantern:open-view:${p.id}`, "submissions");
              } catch {
                /* opens at the last view instead */
              }
            }}
          >
            {due}
          </span>
        )}
        <span className="book-meta">Continue writing →</span>
      </a>
      <span className="book-tools">
        {tools}
        {onArchive && (
          <button className="icon-btn" aria-label={`Archive ${p.title}`} title="Archive" onClick={onArchive}>
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 3.5h11v3h-11zM3.5 6.5v6h9v-6M6.5 9h3" /></svg>
          </button>
        )}
        {onRestore && (
          <button className="icon-btn" aria-label={`Restore ${p.title}`} title="Restore to shelf" onClick={onRestore}>
            <RestoreIcon />
          </button>
        )}
        <button className="icon-btn" aria-label={`Delete ${p.title}`} title="Delete" onClick={onDelete}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.7 8.5h5.6l.7-8.5" /></svg>
        </button>
      </span>
    </li>
  );
}

export function RestoreIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3 7.5A5 5 0 1 1 4.5 11.5M3 3.5v4h4" />
    </svg>
  );
}

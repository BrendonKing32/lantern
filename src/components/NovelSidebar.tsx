import { useRef, useState, type ComponentProps, type RefObject } from "react";
import { navigate } from "../router";
import { ago } from "../when";
import type { DeletedChapter, Milestone, ProjectDetail } from "../../shared/types";
import { ChapterList } from "./ChapterList";
import { LanternMark } from "./LanternMark";
import { RestoreIcon } from "./ProjectList";
import { TargetMeter } from "./TargetMeter";

interface Props {
  sidebarRef: RefObject<HTMLElement | null>;
  closeRef: RefObject<HTMLButtonElement | null>;
  /** On narrow screens the sidebar is a drawer over the desk. */
  drawerOpen: boolean;
  onCloseDrawer: () => void;
  /** On wide screens the sidebar can be hidden; **Chapters** in the desk bar brings it back. */
  hideRef: RefObject<HTMLButtonElement | null>;
  onHide: () => void;
  project: ProjectDetail["project"];
  /** Called with whatever was typed; it may be blank or unchanged. */
  onRename: (title: string) => void;
  onTarget: ComponentProps<typeof TargetMeter>["onChange"];
  bookWords: number;
  /** The latest milestone, to count words since. */
  milestone: Milestone | undefined;
  /** The novel was opened from this device's copy. The chapter list has its own, wider `offline`. */
  offline: boolean;
  /** Its rows are memoized, so the callbacks in here must keep their identity. */
  chapterList: ComponentProps<typeof ChapterList>;
  onAddChapter: () => void;
  onAddAct: () => void;
  trash: DeletedChapter[];
  onRestore: (c: DeletedChapter) => void;
}

/** The novel's title, progress and chapters, beside the desk. */
export function NovelSidebar({
  sidebarRef, closeRef, drawerOpen, onCloseDrawer, hideRef, onHide, project, onRename, onTarget, bookWords, milestone, offline,
  chapterList, onAddChapter, onAddAct, trash, onRestore,
}: Props) {
  const { chapters, acts } = chapterList;
  const renameRef = useRef<HTMLButtonElement>(null);
  const [renamingTitle, setRenamingTitle] = useState(false);
  const rename = (title: string) => {
    setRenamingTitle(false);
    onRename(title);
  };

  return (
    <aside id="novel-sidebar" ref={sidebarRef} className="sidebar" aria-label="Novel" role={drawerOpen ? "dialog" : undefined} aria-modal={drawerOpen || undefined}>
      <div className="sidebar-head">
        <button className="home-link" onClick={() => navigate()}>
          <LanternMark /> Lantern
        </button>
        <button ref={closeRef} className="btn btn-quiet drawer-close" onClick={onCloseDrawer}>
          Close
        </button>
        <button ref={hideRef} className="btn btn-quiet sidebar-hide" aria-label="Hide chapters" title="Hide the chapter list (Ctrl+Alt+S)" onClick={onHide}>
          Hide
        </button>
      </div>

      {renamingTitle ? (
        <input
          className="book-title-input"
          defaultValue={project.title}
          autoFocus
          aria-label="Novel title"
          onBlur={(e) => rename(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              rename(e.currentTarget.value);
              requestAnimationFrame(() => renameRef.current?.focus());
            }
            if (e.key === "Escape") {
              e.stopPropagation();
              setRenamingTitle(false);
              requestAnimationFrame(() => renameRef.current?.focus());
            }
          }}
        />
      ) : (
        <div className="book-title-row">
          <h2 className="book-title" onDoubleClick={() => setRenamingTitle(true)} title="Double-click to rename">
            {project.title}
          </h2>
          <button ref={renameRef} className="icon-btn book-title-edit" aria-label="Rename novel" onClick={() => setRenamingTitle(true)}>
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M11.5 2.5l2 2L6 12l-3 1 1-3z" /></svg>
          </button>
        </div>
      )}
      {offline && <p className="offline-note">Offline. Writing is kept on this device and saves when you reconnect.</p>}
      <details className="book-progress">
        <summary className="book-count">
          {bookWords.toLocaleString()} words in {chapters.length} {chapters.length === 1 ? "chapter" : "chapters"}
        </summary>
        <TargetMeter
          project={project}
          words={bookWords}
          onChange={onTarget}
        />
        {milestone && <p className="book-count">
          Since {milestone.name}: {bookWords - milestone.word_count >= 0 ? "+" : ""}
          {(bookWords - milestone.word_count).toLocaleString()} words
        </p>}
      </details>

      <ChapterList {...chapterList} />

      <div className="add-row">
        <button className="add-chapter" onClick={onAddChapter}>
          Add chapter
        </button>
        <button
          className="add-chapter"
          onClick={onAddAct}
          disabled={offline}
          title={acts.length ? "Add an empty act at the end" : "Group the chapters into acts"}
        >
          Add act
        </button>
      </div>

      {trash.length > 0 && (
        <details className="trash">
          <summary>Recently deleted ({trash.length})</summary>
          <ul className="trash-list">
            {trash.map((c) => (
              <li key={c.id} className="trash-item">
                <span className="trash-text">
                  <span className="trash-title">{c.title}</span>
                  <span className="trash-meta">
                    {c.word_count.toLocaleString()} words · {ago("deleted", c.deleted_at)}
                  </span>
                </span>
                <button
                  className="icon-btn"
                  aria-label={`Restore ${c.title}`}
                  title="Restore to the end of the book"
                  onClick={() => onRestore(c)}
                >
                  <RestoreIcon />
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </aside>
  );
}

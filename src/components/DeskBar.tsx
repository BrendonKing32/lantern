import type { Ref, RefObject } from "react";
import { openLockSettings, requestLock } from "../lock";
import { LENSES, lensById, type LensId } from "../proseLens";
import { DIALECTS, type Dialect } from "../../shared/types";
import type { EditorControls } from "./ChapterEditor";
import { ThemePicker } from "./ThemePicker";
import { overdueWords } from "./useOverdueReplies";
import { VIEW_LABELS, type View } from "./views";
import type { DeskPanel, ToolPanel } from "./useDeskPanel";

type MenuRef = RefObject<HTMLDetailsElement | null>;

interface Props {
  /** A callback ref: on a phone the bar is positioned from this element (followDeskBar). */
  barRef: Ref<HTMLElement>;
  drawerToggleRef: RefObject<HTMLButtonElement | null>;
  /** The novel view closes these too, on Escape, a click outside, changing view and entering focus mode. */
  menuRefs: { view: MenuRef; tools: MenuRef; more: MenuRef };
  closeMenus: () => void;
  /** Opening one menu closes the others. */
  closeSiblingMenus: (self: HTMLDetailsElement) => void;
  /** Which controls fit in the bar at this window size. */
  layout: { phone: boolean; viewMenu: boolean; themeInMore: boolean };
  /** Faded while the writer types. */
  quiet: boolean;
  drawerOpen: boolean;
  /** Opens the drawer, or on wide screens shows the hidden chapter list. */
  onOpenDrawer: () => void;
  view: View;
  onView: (v: View) => void;
  onSearch: () => void;
  onFocus: () => void;
  overdueCount: number;
  unseenChanges: number;
  offline: boolean;
  /** Whether there's a chapter for the tools to work on. */
  hasChapter: boolean;
  /** Edit and Done, on a phone. */
  phoneEditing: { readOnly: boolean; opening: boolean; onToggle: () => void };
  controls: { current: EditorControls | null };
  /** Split chapter here. `blocked` says why it can't be used now, or is null. */
  splitting: { blocked: string | null; onSplit: () => void };
  /** Why Read aloud can't run here, or null when it can. */
  readAloudBlocked: string | null;
  panels: {
    /** The panel beside the page, if any. */
    open: NonNullable<DeskPanel>["kind"] | undefined;
    onToggle: (kind: ToolPanel) => void;
  };
  /** The chapter or entry kept open beside the page. `fits` is false where the window is too narrow. */
  reference: { open: boolean; fits: boolean; onToggle: () => void };
  grammar: { on: boolean; dialect: Dialect; onChange: (next: Dialect | "off") => void };
  sceneLabels: { on: boolean; onToggle: () => void };
  /** The prose lens in use, or null. */
  lens: { id: LensId | null; onChange: (next: LensId | null) => void };
  onPomodoro: () => void;
  onMarkdownShortcuts: () => void;
  onImport: () => void;
  onMilestones: () => void;
  onExport: () => void;
  onShare: () => void;
  onChanges: () => void;
}

/** The bar over the desk: the views, and the View, Tools and More menus. */
export function DeskBar({
  barRef, drawerToggleRef, menuRefs, closeMenus, closeSiblingMenus, layout, quiet, drawerOpen, onOpenDrawer,
  view, onView, onSearch, onFocus, overdueCount, unseenChanges, offline, hasChapter, phoneEditing,
  controls, splitting, readAloudBlocked, panels, reference, grammar, sceneLabels, lens,
  onPomodoro, onMarkdownShortcuts, onImport, onMilestones, onExport, onShare, onChanges,
}: Props) {
  const { phone, viewMenu, themeInMore } = layout;
  const historyOpen = panels.open === "history";
  const notesOpen = panels.open === "notes";
  const checkOpen = panels.open === "check";
  const cutsOpen = panels.open === "cuts";
  const referenceOpen = reference.open && reference.fits;
  const viewButtons = VIEW_LABELS.map(([v, label]) => (
    <button
      key={v}
      className={`btn btn-quiet${view === v ? " is-on" : ""}`}
      aria-pressed={view === v}
      onClick={() => onView(v)}
    >
      {label}
      {v === "submissions" && overdueCount > 0 && (
        <span className="view-count" aria-label={`, ${overdueWords(overdueCount)}`}>{overdueCount}</span>
      )}
    </button>
  ));
  // Search has its own button, so while it's open the View menu names no view.
  const currentViewLabel = VIEW_LABELS.find(([v]) => v === view)?.[1];
  const searchButton = (
    <button
      className={`btn btn-quiet${view === "search" ? " is-on" : ""}`}
      aria-pressed={view === "search"}
      onClick={onSearch}
    >
      Search
    </button>
  );

  const focusButton = view === "write" && hasChapter && (
    <button className="btn btn-quiet" title="Hide everything but the page (Ctrl+Alt+F)" onClick={onFocus}>
      Focus
    </button>
  );

  const toolItems = (
    <>
      <button
        className={`btn btn-quiet history-toggle${historyOpen ? " is-on" : ""}`}
        aria-pressed={historyOpen}
        onClick={() => {
          closeMenus();
          panels.onToggle("history");
        }}
      >
        History
      </button>
      <button
        className={`btn btn-quiet${notesOpen ? " is-on" : ""}`}
        aria-pressed={notesOpen}
        disabled={!hasChapter}
        onClick={() => {
          closeMenus();
          panels.onToggle("notes");
        }}
      >
        Notes
      </button>
      <button className="btn btn-quiet" disabled={!hasChapter} onClick={() => {
        closeMenus();
        controls.current?.addNote?.();
      }}>
        Add note
      </button>
      <button
        className={`btn btn-quiet${cutsOpen ? " is-on" : ""}`}
        aria-pressed={cutsOpen}
        title="Passages set aside from this novel"
        onClick={() => {
          closeMenus();
          panels.onToggle("cuts");
        }}
      >
        Cuts
      </button>
      {!phone && (
        <button
          className={`btn btn-quiet${referenceOpen ? " is-on" : ""}`}
          aria-pressed={referenceOpen}
          disabled={!hasChapter || !reference.fits}
          title={reference.fits ? "Keep another chapter or a guide entry open beside the page" : "Reference needs a wider window"}
          onClick={() => {
            closeMenus();
            reference.onToggle();
          }}
        >
          Reference
        </button>
      )}
      <button
        className="btn btn-quiet"
        disabled={!hasChapter || phoneEditing.readOnly}
        title={phoneEditing.readOnly ? "Choose Edit to set a passage aside" : "Take the selected passage out of the chapter and keep it in Cuts (Ctrl+Alt+A)"}
        onClick={() => {
          closeMenus();
          controls.current?.setAside?.();
        }}
      >
        Set aside
      </button>
      <button
        className="btn btn-quiet"
        disabled={!hasChapter || splitting.blocked !== null}
        title={splitting.blocked ?? "Start a new chapter from the caret"}
        onClick={() => {
          closeMenus();
          splitting.onSplit();
        }}
      >
        Split chapter here
      </button>
      <button
        className="btn btn-quiet"
        disabled={!hasChapter || readAloudBlocked !== null}
        title={readAloudBlocked ?? "Read the chapter from the caret, or just the selection (Ctrl+Alt+P)"}
        onClick={() => {
          closeMenus();
          controls.current?.readAloud?.();
        }}
      >
        Read aloud
      </button>
      <button className="btn btn-quiet" onClick={() => {
        closeMenus();
        onPomodoro();
      }}>
        Pomodoro timer
      </button>
      <button className="btn btn-quiet" onClick={() => {
        closeMenus();
        onMarkdownShortcuts();
      }}>
        Markdown shortcuts
      </button>
      <button
        className={`btn btn-quiet${checkOpen ? " is-on" : ""}`}
        aria-pressed={checkOpen}
        title="Check this chapter against the story guide"
        onClick={() => {
          closeMenus();
          panels.onToggle("check");
        }}
      >
        Check
      </button>
      <button
        className="btn btn-quiet"
        disabled={!hasChapter || !grammar.on}
        title={grammar.on ? "Go through this chapter's grammar and spelling problems (F8)" : "Turn on grammar checking to use this"}
        onClick={() => {
          closeMenus();
          controls.current?.grammarProblems?.();
        }}
      >
        Grammar problems
      </button>
      <span className="desk-more-divider" />
      <button
        className={`btn btn-quiet${sceneLabels.on ? " is-on" : ""}`}
        aria-pressed={sceneLabels.on}
        onClick={() => {
          closeMenus();
          sceneLabels.onToggle();
        }}
      >
        Scene labels
      </button>
      <select
        className={`theme-picker grammar-picker desk-more-select${grammar.on ? " is-on" : ""}`}
        aria-label="Grammar checking"
        title="Underline grammar and spelling problems (checked on this device by Harper)"
        value={grammar.on ? grammar.dialect : "off"}
        onChange={(e) => {
          closeMenus();
          grammar.onChange(e.target.value as Dialect | "off");
        }}
      >
        <option value="off">Grammar off</option>
        {DIALECTS.map((d) => (
          <option key={d.id} value={d.id}>
            Grammar: {d.name}
          </option>
        ))}
      </select>
      <select
        className={`theme-picker grammar-picker desk-more-select${lens.id ? " is-on" : ""}`}
        aria-label="Prose lens"
        title="Mark one habit of style at a time, to look at while revising"
        disabled={!hasChapter}
        value={lens.id ?? "off"}
        onChange={(e) => {
          closeMenus();
          lens.onChange(lensById(e.target.value)?.id ?? null);
        }}
      >
        <option value="off">Lens off</option>
        {LENSES.map((l) => (
          <option key={l.id} value={l.id}>
            Lens: {l.label}
          </option>
        ))}
      </select>
    </>
  );

  return (
    <header ref={barRef} className={`desk-bar${quiet ? " is-quiet" : ""}`}>
      <button ref={drawerToggleRef} className="btn btn-quiet drawer-toggle" aria-controls="novel-sidebar" aria-expanded={drawerOpen} title="Show the chapter list (Ctrl+Alt+S)" onClick={onOpenDrawer}>
        Chapters
      </button>
      {!phone && viewMenu && (
        <details className="desk-more view-menu" ref={menuRefs.view} onToggle={(e) => closeSiblingMenus(e.currentTarget)}>
          <summary className={`btn btn-quiet${overdueCount > 0 ? " has-news" : ""}`}>
            {currentViewLabel ? <><span className="visually-hidden">View: </span>{currentViewLabel}</> : "View"}
            {overdueCount > 0 && <span className="visually-hidden"> ({overdueWords(overdueCount)})</span>}
          </summary>
          <div className="desk-more-menu" role="group" aria-label="View">{viewButtons}</div>
        </details>
      )}
      {!phone && !viewMenu && <div className="view-switch" role="group" aria-label="View">{viewButtons}</div>}
      {phone && view === "write" && hasChapter && (
        <button
          className={`btn${phoneEditing.readOnly ? " btn-quiet" : " btn-lamp"}`}
          disabled={phoneEditing.opening}
          title={phoneEditing.readOnly ? "Write in this chapter" : "Back to reading"}
          onClick={phoneEditing.onToggle}
        >
          {phoneEditing.readOnly ? "Edit" : "Done"}
        </button>
      )}
      <span className="desk-spacer" />
      <div className="desk-actions">
        {!phone && searchButton}
        {!phone && focusButton}
        {view === "write" && !phone && (
          <details className="desk-more" ref={menuRefs.tools} onToggle={(e) => closeSiblingMenus(e.currentTarget)}>
            <summary className={`btn btn-quiet${historyOpen || checkOpen || notesOpen || cutsOpen || referenceOpen || grammar.on || lens.id ? " is-on" : ""}`}>
              Tools
            </summary>
            <div className="desk-more-menu">{toolItems}</div>
          </details>
        )}
        <details className="desk-more" ref={menuRefs.more} onToggle={(e) => closeSiblingMenus(e.currentTarget)}>
          <summary className={`btn btn-quiet${unseenChanges > 0 ? " has-news" : ""}`}>
            More
            {unseenChanges > 0 && <span className="visually-hidden"> ({unseenChanges} new AI changes)</span>}
          </summary>
          <div className="desk-more-menu">
            {phone && (
              <>
                <div role="group" aria-label="View">{viewButtons}</div>
                {searchButton}
                {focusButton}
                <ThemePicker />
                <span className="desk-more-divider" />
              </>
            )}
            {themeInMore && !phone && (
              <>
                <ThemePicker />
                <span className="desk-more-divider" />
              </>
            )}
            <button
              className="btn btn-quiet"
              disabled={offline}
              title={offline ? "Importing needs a connection" : undefined}
              onClick={() => {
                closeMenus();
                onImport();
              }}
            >
              Import chapters
            </button>
            <button
              className="btn btn-quiet"
              onClick={() => {
                closeMenus();
                onMilestones();
              }}
            >
              Milestones
            </button>
            <button
              className="btn btn-quiet"
              onClick={() => {
                closeMenus();
                onExport();
              }}
            >
              Export
            </button>
            {!offline && (
              <button
                className="btn btn-quiet"
                onClick={() => {
                  closeMenus();
                  onShare();
                }}
              >
                Share
              </button>
            )}
            {!offline && (
              <button
                className="btn btn-quiet"
                onClick={() => {
                  closeMenus();
                  onChanges();
                }}
              >
                AI changes
                {unseenChanges > 0 && (
                  <span className="news-count" aria-label={`${unseenChanges} new`}>{unseenChanges}</span>
                )}
              </button>
            )}
            {view === "write" && phone && (
              <>
                <span className="desk-more-divider" />
                {toolItems}
              </>
            )}
            <span className="desk-more-divider" />
            <button
              className="btn btn-quiet"
              title="Cover Lantern until you type your passcode (Ctrl+Alt+L)"
              onClick={() => {
                closeMenus();
                requestLock();
              }}
            >
              Lock
            </button>
            <button
              className="btn btn-quiet"
              onClick={() => {
                closeMenus();
                openLockSettings();
              }}
            >
              Lock settings
            </button>
          </div>
        </details>
        {!themeInMore && <ThemePicker />}
      </div>
    </header>
  );
}

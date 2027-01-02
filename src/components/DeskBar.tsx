import { useId, type ReactNode, type Ref, type RefObject } from "react";
import { openLockSettings, requestLock } from "../lock";
import { LENSES, lensById, type LensId } from "../proseLens";
import { DIALECTS, type Dialect } from "../../shared/types";
import { ariaShortcut, shortcutLabel } from "../shortcuts";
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
  onGoTo: () => void;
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
  /** Done in this round, for the chapter on screen. Null unless a revision round is open. */
  round: { done: boolean; offline: boolean; onToggle: () => void } | null;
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
  onNextNote: () => void;
  onPomodoro: () => void;
  onMarkdownShortcuts: () => void;
  onImport: () => void;
  onMilestones: () => void;
  onExport: () => void;
  onShare: () => void;
  onChanges: () => void;
}

interface ToolOptions {
  /** For a tool that stays on: whether it is. */
  on?: boolean;
  /** Its shortcut, as src/shortcuts.ts writes them. */
  keys?: string;
  disabled?: boolean;
  title?: string;
}

/** Some of the tools, under a heading. */
function ToolGroup({ name, children }: { name: string; children: ReactNode }) {
  const id = useId();
  return (
    <div className="tool-group" role="group" aria-labelledby={id}>
      <span className="tool-group-name" id={id}>{name}</span>
      {children}
    </div>
  );
}

/** The bar over the desk: the views, and the View, Tools and More menus. */
export function DeskBar({
  barRef, drawerToggleRef, menuRefs, closeMenus, closeSiblingMenus, layout, quiet, drawerOpen, onOpenDrawer,
  view, onView, onGoTo, onSearch, onFocus, overdueCount, unseenChanges, offline, hasChapter, phoneEditing,
  controls, splitting, round, readAloudBlocked, panels, reference, grammar, sceneLabels, lens,
  onNextNote, onPomodoro, onMarkdownShortcuts, onImport, onMilestones, onExport, onShare, onChanges,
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

  /** One item in the tools: closes the menu, then does its job. Phones have no shortcuts to show. */
  const tool = (label: string, onClick: () => void, { on, keys, disabled, title }: ToolOptions = {}) => (
    <button
      className={`btn btn-quiet${on ? " is-on" : ""}`}
      aria-pressed={on}
      aria-keyshortcuts={keys && ariaShortcut(keys)}
      disabled={disabled}
      title={title}
      onClick={() => {
        closeMenus();
        onClick();
      }}
    >
      {label}
      {keys && !phone && <span className="tool-keys" aria-hidden="true">{shortcutLabel(keys)}</span>}
    </button>
  );
  const toolItems = (
    <>
      {!phone && <div className="tool-group">{tool("Go to…", onGoTo, { keys: "Mod+Alt+G" })}</div>}
      <ToolGroup name="Panels">
        {tool("History", () => panels.onToggle("history"), { on: historyOpen })}
        {tool("Notes", () => panels.onToggle("notes"), { on: notesOpen, disabled: !hasChapter })}
        {tool("Cuts", () => panels.onToggle("cuts"), { on: cutsOpen, title: "Passages set aside from this novel" })}
        {!phone && tool("Reference", reference.onToggle, {
          on: referenceOpen,
          disabled: !hasChapter || !reference.fits,
          title: reference.fits ? "Keep another chapter or a guide entry open beside the page" : "Reference needs a wider window",
        })}
      </ToolGroup>
      <ToolGroup name="This chapter">
        {tool("Add note", () => controls.current?.addNote?.(), { keys: "Mod+Alt+M", disabled: !hasChapter })}
        {tool("Set aside", () => controls.current?.setAside?.(), {
          keys: "Mod+Alt+A",
          disabled: !hasChapter || phoneEditing.readOnly,
          title: phoneEditing.readOnly ? "Choose Edit to set a passage aside" : "Take the selected passage out of the chapter and keep it in Cuts",
        })}
        {tool("Split chapter here", splitting.onSplit, {
          disabled: !hasChapter || splitting.blocked !== null,
          title: splitting.blocked ?? "Start a new chapter from the caret",
        })}
        {tool("Read aloud", () => controls.current?.readAloud?.(), {
          keys: "Mod+Alt+P",
          disabled: !hasChapter || readAloudBlocked !== null,
          title: readAloudBlocked ?? "Read the chapter from the caret, or just the selection",
        })}
        {round && tool("Done in this round", round.onToggle, {
          on: round.done,
          disabled: !hasChapter || round.offline,
          title: round.offline ? "Ticking a chapter needs a connection" : "Tick this chapter off in the open revision round",
        })}
      </ToolGroup>
      <ToolGroup name="Checking">
        {tool("Check", () => panels.onToggle("check"), { on: checkOpen, title: "Check this chapter against the story guide" })}
        {tool("Grammar problems", () => controls.current?.grammarProblems?.(), {
          keys: "F8",
          disabled: !hasChapter || !grammar.on,
          title: grammar.on ? "Go through this chapter's grammar and spelling problems" : "Turn on grammar checking to use this",
        })}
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
      </ToolGroup>
      <ToolGroup name="Writing">
        {tool("Scene labels", sceneLabels.onToggle, { on: sceneLabels.on })}
        {tool("Note for next time", onNextNote, { title: "Leave yourself a note to see when you next open this novel" })}
        {tool("Pomodoro timer", onPomodoro, { keys: "Mod+Alt+O" })}
        {tool("Markdown shortcuts", onMarkdownShortcuts, { keys: "Mod+Shift+/" })}
      </ToolGroup>
    </>
  );

  return (
    <header ref={barRef} className={`desk-bar${quiet ? " is-quiet" : ""}`}>
      <button ref={drawerToggleRef} className="btn btn-quiet drawer-toggle" aria-controls="novel-sidebar" aria-expanded={drawerOpen} title="Show the chapter list (Ctrl+Alt+S)" onClick={onOpenDrawer}>
        Chapters
      </button>
      {viewMenu && (
        <details className="desk-more view-menu" ref={menuRefs.view} onToggle={(e) => closeSiblingMenus(e.currentTarget)}>
          <summary className={`btn btn-quiet${overdueCount > 0 ? " has-news" : ""}`}>
            <span className="view-menu-name">
              {currentViewLabel ? <><span className="visually-hidden">View: </span>{currentViewLabel}</> : "View"}
            </span>
            {overdueCount > 0 && <span className="visually-hidden"> ({overdueWords(overdueCount)})</span>}
          </summary>
          <div className="desk-more-menu" role="group" aria-label="View">{viewButtons}</div>
        </details>
      )}
      {!viewMenu && <div className="view-switch" role="group" aria-label="View">{viewButtons}</div>}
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
            <div className="desk-more-menu tools-menu">{toolItems}</div>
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
                {tool("Go to…", onGoTo)}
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

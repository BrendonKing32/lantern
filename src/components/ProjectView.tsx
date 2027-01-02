import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { api, describeError } from "../api";
import { nameResolver } from "../../shared/sceneNames";
import { navigate, openSeriesGuide, type OpenItem } from "../router";
import { loadProject } from "../sync";
import { ExportDialog } from "./ExportDialog";
import { MilestoneDialogs } from "./MilestoneDialogs";
import { ShareDialog } from "./ShareDialog";
import { ImportDialog } from "./ImportDialog";
import { ClaudeChangesDialog } from "./ClaudeChangesDialog";
import { Corkboard } from "./Corkboard";
import { SceneBoard } from "./SceneBoard";
import { ScenePlans } from "./ScenePlans";
import { MarkdownShortcutsDialog } from "./MarkdownShortcutsDialog";
import { GoToDialog } from "./GoToDialog";
import { Pomodoro } from "./Pomodoro";
import { SearchPanel } from "./SearchPanel";
import { useBookSearch } from "./useBookSearch";
import { BibleView } from "./BibleView";
import { RevisionPass } from "./RevisionPass";
import { TasksView } from "./TasksView";
import { AnalyticsView, SubmissionsView, TimelineView } from "../deferredViews";
import { DeferredBoundary } from "../deferred";
import { LinkPeek } from "./LinkPeek";
import { ScenePeek } from "./ScenePeek";
import { NovelSidebar } from "./NovelSidebar";
import { DeskBar } from "./DeskBar";
import { DeskStatus, FocusBar } from "./DeskStatus";
import { followDeskBar } from "../phoneWriting";
import { cache } from "../local";
import { selectChapter } from "../resume";
import { chapterPlaces } from "../../shared/relationships";
import { isSeriesEntry, linkKey } from "../../shared/wikilinks";
import { ChapterEditor, type EditorControls, type EditorPlace, type SaveState } from "./ChapterEditor";
import { CheckPanel, type CheckTab } from "./CheckPanel";
import { CutsPanel } from "./CutsPanel";
import { CutsNotice, useCuts } from "./useCuts";
import { NextNote } from "./NextNote";
import { useNextNote } from "./useNextNote";
import { grammarEnabled, preloadGrammar, setGrammarEnabled } from "../grammar";
import { syncGrammarLists } from "../grammarLists";
import { sceneLabelsEnabled, setSceneLabelsEnabled } from "../sceneLabels";
import { deviceVoices, readAloudUnavailable } from "../readAloudSettings";
import { placeKey, type Place } from "../goTo";
import type { TextPlace } from "../textPlace";
import { lensById, type LensId } from "../proseLens";
import { rememberedLens, rememberLens } from "../proseLensSettings";
import { attachmentCounts, ownerAttachments, replaceOwner, type AttachmentOwner } from "../attachments";
import type { Attachment, BibleKind, GuideEntry, ChapterMeta, Dialect, ProjectDetail, SaveResult, SceneMeta, PlanKind, PlanMatch } from "../../shared/types";
import { VIEWS, type View } from "./views";
import { keepForSpellings, keepHabits } from "../bookHabitsKept";
import { peekScene, useLabelSnapshot } from "./useLabelSnapshot";
import { useSceneBoard, useSceneListing } from "./useScenePlans";
import { useGuideMap } from "./useGuideMap";
import { useStoryGuideEntries } from "./useStoryGuideEntries";
import { useSearchChapter } from "./useSearchChapter";
import { useSplitJoin } from "./useSplitJoin";
import { withNewerSaves } from "../splitJoin";
import { useOverdueReplies } from "./useOverdueReplies";
import { useMilestones } from "./useMilestones";
import { mayLeave } from "../leaveGuard";
import { useNovelOutline } from "./useNovelOutline";
import { useDeskPanel } from "./useDeskPanel";
import { isChaptersShortcut, useDrawer } from "./useDrawer";
import { useFocusMode } from "./useFocusMode";
import { useGoTo } from "./useGoTo";
import { useMediaQuery } from "./useMediaQuery";
import { usePanelRequest } from "./usePanelRequest";
import { useQuietBar } from "./useQuietBar";
import { useReadOn } from "./useReadOn";
import { useReference } from "./useReference";
import { useRevisionRounds } from "./useRevisionRounds";
import { ReferencePane } from "./ReferencePane";

// The scene-label snapshot moved beside its hook; its tests still import it from here.
export { peekScene, useLabelSnapshot };

const PHONE = "(max-width: 600px)";
/** Keep in step with the compact desk bar in styles.css. */
const THEME_IN_MORE = "(max-width: 1639px)";
/**
 * Where the views don't fit in the switch beside Search, Focus, Tools and
 * More, they go in a View menu (docs/design/tablet-view-menu.md), on phones
 * too. Keep in step with .view-menu in styles.css.
 */
const VIEW_MENU = "(max-width: 1379px)";

/** Where the shelf asks a novel to open, once. */
export const openViewKey = (projectId: string) => `lantern:open-view:${projectId}`;

// With no daily goal, session words at which the lamp reaches full brightness.
const FULL_GLOW_WORDS = 1000;

interface Props {
  projectId: string;
  chapterId?: string;
  open?: OpenItem;
  /** Text to select in the chapter once it opens, such as a series search result. */
  find?: string;
  /** Which copy of `find` to select, from 0, when it appears more than once. */
  findOccurrence?: number;
}

export function ProjectView({ projectId, chapterId, open, find, findOccurrence }: Props) {
  const [detail, setDetail] = useState<ProjectDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [live, setLive] = useState<Record<string, number>>({});
  const [save, setSave] = useState<{ state: SaveState; detail?: string }>({ state: "loading" });
  const voiceList = useSyncExternalStore(deviceVoices.subscribe, deviceVoices.get, deviceVoices.get);
  const viewMenu = useMediaQuery(VIEW_MENU);
  // Below desktop widths (tablets in either orientation, small laptops) the theme
  // picker moves into More so the bar stays one row. It's as wide as its longest
  // theme name, so it costs more room than any button.
  const themeInMore = useMediaQuery(THEME_IN_MORE);
  // Rotating a phone crosses the breakpoint; coming back keeps the mode the writer left.
  const phone = useMediaQuery(PHONE);
  const [editingChapter, setEditingChapter] = useState<string | null>(null);
  const moreMenuRef = useRef<HTMLDetailsElement>(null);
  const toolsMenuRef = useRef<HTMLDetailsElement>(null);
  const viewMenuRef = useRef<HTMLDetailsElement>(null);
  // The desk bar's menus: View (tablets), Tools and More. One is open at a time.
  const deskMenus = () => [viewMenuRef.current, toolsMenuRef.current, moreMenuRef.current];
  const [markdownShortcutsOpen, setMarkdownShortcutsOpen] = useState(false);
  const [pomodoroOpen, setPomodoroOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [milestonesOpen, setMilestonesOpen] = useState(false);
  // Overdue replies for this novel, shown on the Submissions button. Absent offline.
  const [overdueCount, setOverdueCount] = useOverdueReplies(projectId);
  const [shareOpen, setShareOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [readingShareId, setReadingShareId] = useState<string | null>(null);
  const [foundFeedback, setFoundFeedback] = useState<string | null>(null);
  const [changesOpen, setChangesOpen] = useState(false);
  const [unseenChanges, setUnseenChanges] = useState(0);
  const { drawerOpen, setDrawerOpen, closeDrawer, sidebarRef, drawerToggleRef, drawerCloseRef, chaptersHidden, hideChapters, openChapters, toggleChapters, hideRef } = useDrawer();
  useEffect(() => {
    const closeOnOutsideClick = (event: PointerEvent) => {
      for (const menu of deskMenus()) {
        if (menu?.open && event.target instanceof Node && !menu.contains(event.target)) menu.open = false;
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const menu = deskMenus().find((m) => m?.open);
      if (menu) {
        menu.open = false;
        menu.querySelector("summary")?.focus();
      }
    };
    document.addEventListener("pointerdown", closeOnOutsideClick);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsideClick);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, []);
  // Write (the editor), the corkboard or the story guide. Remembered per novel for this tab.
  const viewKey = `lantern:view:${projectId}`;
  const [view, setViewState] = useState<View>(() => {
    // An entry or card to open, such as one just captured from the shelf.
    if (open) return open.view;
    if (find) return "write";
    // A one-time request from the shelf, such as opening at Submissions.
    try {
      const once = sessionStorage.getItem(openViewKey(projectId)) as View | null;
      sessionStorage.removeItem(openViewKey(projectId));
      if (once && VIEWS.includes(once)) return once;
    } catch {
      /* open as usual */
    }
    if (!chapterId) return "write";
    try {
      const v = sessionStorage.getItem(viewKey) as View | null;
      return v && VIEWS.includes(v) ? v : "write";
    } catch {
      return "write";
    }
  });
  // What a search result opened, for the view it's in to go to. Leaving that view forgets it.
  const [found, setFound] = useState<{ kind: PlanKind; id: string } | null>(null);
  const foundId = (kind: PlanKind) => (found?.kind === kind ? found.id : undefined);
  const closeDeskMenus = () => {
    for (const menu of deskMenus()) if (menu) menu.open = false;
  };
  // Opening one menu closes the others.
  const closeSiblingMenus = (self: HTMLDetailsElement) => {
    if (!self.open) return;
    for (const menu of deskMenus()) if (menu && menu !== self) menu.open = false;
  };
  // Where the writer was when they left the editor, so the story guide can send them back.
  const leftAt = useRef<{ chapterId: string; place: EditorPlace } | null>(null);
  // Where each chapter was left on this visit, for Go to.
  const leftPlaces = useRef(new Map<string, TextPlace>());
  const keepPlace = useCallback(() => {
    const id = editorControls.current?.showing?.();
    const place = editorControls.current?.onScreen?.();
    if (id && place) leftPlaces.current.set(id, place);
  }, []);
  /** Show a view. False if the writer chose to stay with unsaved edits in this one. */
  const setView = (v: View): boolean => {
    closeDeskMenus();
    if (v !== view && !mayLeave()) return false;
    if (view === "write" && v !== "write") {
      keepPlace();
      const place = editorControls.current?.place();
      leftAt.current = place && selected ? { chapterId: selected.id, place } : null;
    }
    if ((v === "scenes" || v === "timeline") && v !== view) sceneListing.setScenes(null);
    // The footer's save state belongs to the chapter editor, which unmounts
    // outside Write. Start fresh so a return never shows a stale state.
    if (v !== view) setSave({ state: "loading" });
    setViewState(v);
    setEditingChapter(null);
    setFound(null);
    closePanel();
    try {
      sessionStorage.setItem(viewKey, v);
    } catch {
      /* only a convenience */
    }
    return true;
  };
  const board = view === "board";

  // Story guide entries, for the Story Guide view and [[links]] in chapters.
  const { entries, setEntries, index, seriesGuide, linkEntries, entriesLoaded, relationships, relationshipsLoaded, relationshipActions } = useStoryGuideEntries(projectId);
  const resolveName = useMemo(() => nameResolver(index), [index]);
  const openSeriesEntry = (entryId: string) =>
    seriesGuide.series && openSeriesGuide({ seriesId: seriesGuide.series.id, entryId, fromProjectId: projectId });
  const [entryId, setEntryId] = useState<string | null>(open?.view === "bible" ? open.id : null);
  const { map: guideMap, changeMap: changeGuideMap } = useGuideMap(projectId, open?.view === "bible");
  /** Show an entry in the Story Guide. False if the writer chose to stay with unsaved edits. */
  const openEntry = (id: string): boolean => {
    // setView asks only when it changes the view.
    if (view === "bible" && id !== entryId && !mayLeave()) return false;
    if (!setView("bible")) return false;
    setEntryId(id);
    changeGuideMap({ on: false });
    return true;
  };
  // Attachments on story guide entries and scene cards: one list per novel, kept for offline.
  const [attachments, setAttachmentsState] = useState<Attachment[]>([]);
  const setOwnerAttachments = useCallback(
    (owner: AttachmentOwner, next: Attachment[]) =>
      setAttachmentsState((list) => {
        const all = replaceOwner(list, owner, next);
        void cache.setAttachments(projectId, all);
        return all;
      }),
    [projectId],
  );
  const sceneAttachmentCounts = useMemo(() => attachmentCounts(attachments.filter((a) => a.scene_id)), [attachments]);
  useEffect(() => {
    let live = true;
    setAttachmentsState([]);
    api
      .listAttachments(projectId)
      .then((list) => {
        if (!live) return;
        setAttachmentsState(list);
        void cache.setAttachments(projectId, list);
      })
      .catch(() => cache.attachments(projectId).then((list) => { if (live && list) setAttachmentsState(list); }))
      .catch(() => {});
    return () => { live = false; };
  }, [projectId]);
  const [grammarOn, setGrammarOn] = useState(grammarEnabled);
  useEffect(() => setGrammarEnabled(grammarOn), [grammarOn]);
  // With grammar checking on, fetch the checker while the writer finds their place, so the
  // chapter's first check doesn't wait for it. With it off, it's never fetched.
  useEffect(() => (grammarOn ? preloadGrammar() : undefined), [grammarOn]);
  const [sceneLabelsOn, setSceneLabelsOn] = useState(sceneLabelsEnabled);
  useEffect(() => setSceneLabelsEnabled(sceneLabelsOn), [sceneLabelsOn]);
  const [lens, setLens] = useState<LensId | null>(rememberedLens);
  useEffect(() => rememberLens(lens), [lens]);

  // The Check tab last used, kept while the panel is closed.
  const [checkTab, setCheckTab] = useState<CheckTab>("chapter");
  const editorControls = useRef<EditorControls | null>(null);
  const openPomodoro = useCallback(() => setPomodoroOpen(true), []);
  const closePomodoro = useCallback(() => setPomodoroOpen(false), []);
  useEffect(() => {
    const open = () => setMarkdownShortcutsOpen(true);
    window.addEventListener("lantern:markdown-reference", open);
    return () => window.removeEventListener("lantern:markdown-reference", open);
  }, []);
  /** Make an entry for a name on a scene card, without leaving the card. */
  const addNamed = async (name: string, kind: BibleKind) => {
    const entry = await api.createEntry(projectId, { name, kind });
    setEntries((list) => [...list, entry]);
  };
  const createFromLink = async (name: string, kind: BibleKind) => {
    try {
      const e = await api.createEntry(projectId, { name, kind });
      setEntries((list) => [...list, e]);
      setEntryId(e.id);
      changeGuideMap({ on: false });
      setView("bible");
    } catch (err) {
      alert(describeError(err));
    }
  };
  const [offline, setOffline] = useState(false);
  const [disconnected, setDisconnected] = useState(() => !navigator.onLine);
  useEffect(() => {
    const update = () => setDisconnected(!navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => { window.removeEventListener("online", update); window.removeEventListener("offline", update); };
  }, []);
  const milestoneState = useMilestones(projectId, disconnected);
  const { milestones, milestonesError, refreshMilestones, setComparison } = milestoneState;
  const [lastChapterId, setLastChapterId] = useState<string | null>(null);
  // One scene listing for Scenes, Timeline and the Corkboard.
  const sceneListing = useSceneListing(projectId, view);
  const { scenes, placeholders, threads, payoffs, scenesError, scenesOffline } = sceneListing;
  // Opening another entry or card while this novel is open (the first one is opened above).
  const openedItem = useRef(open ? `${open.view}:${open.id}` : null);
  useEffect(() => {
    if (!open) return;
    const key = `${open.view}:${open.id}`;
    if (openedItem.current === key) return;
    openedItem.current = key;
    if (open.view === "bible") return void openEntry(open.id);
    if (setView(open.view)) sceneBoard.setSelectedScene(open.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open?.view, open?.id]);
  // Words written today across all novels, and the daily goal (null: none).
  const [today, setToday] = useState<{ words: number; goal: number | null } | null>(null);
  const sessionStart = useRef<Record<string, number>>({});

  /** Fetch the novel. False if it came from this device. */
  const fetchNovel = useCallback(async (initial = false) => {
    const [{ data, offline }, lastChapter] = await Promise.all([loadProject(projectId), initial ? cache.lastChapter(projectId) : null]);
    if (initial) setLastChapterId(lastChapter);
    // A chapter may have been saved here since the list was read.
    setDetail((d) => (d ? { ...data, chapters: withNewerSaves(data.chapters, d.chapters) } : data));
    setOffline(offline);
    setError(null);
    return !offline;
  }, [projectId]);
  const load = useCallback((initial = false) => {
    fetchNovel(initial).catch((e) => setError(describeError(e)));
  }, [fetchNovel]);

  useEffect(() => load(true), [load]);
  // Fetch the export code in the background, so the service worker keeps it
  // and exporting works offline too.
  useEffect(() => {
    const t = window.setTimeout(() => void import("../export").catch(() => {}), 4000);
    return () => window.clearTimeout(t);
  }, []);
  useEffect(() => {
    api
      .stats()
      .then((s) => setToday({ words: s.today, goal: s.daily_goal }))
      .catch(() => {});
  }, [projectId]);

  const chapters = detail?.chapters ?? [];
  // Novels saved on this device before acts existed have none.
  const acts = detail?.acts ?? [];

  // AI changes: how many this device hasn't shown yet, checked when the
  // novel opens and whenever the window comes back into focus.
  const seenKey = `lantern:claude-seen:${projectId}`;
  const lastSeen = () => {
    try {
      return localStorage.getItem(seenKey) ?? "";
    } catch {
      return "";
    }
  };
  const markSeen = useCallback(
    (newest: string | null) => {
      setUnseenChanges(0);
      if (!newest) return;
      try {
        localStorage.setItem(seenKey, newest);
      } catch {
        /* only a convenience */
      }
    },
    [seenKey],
  );
  useEffect(() => {
    if (offline) return;
    let live = true;
    const check = () => {
      if (document.visibilityState !== "visible") return;
      api
        .claudeChanges(projectId)
        .then((list) => {
          if (!live) return;
          const seen = lastSeen();
          setUnseenChanges(list.filter((c) => c.created_at > seen).length);
        })
        .catch(() => {});
    };
    check();
    window.addEventListener("focus", check);
    return () => {
      live = false;
      window.removeEventListener("focus", check);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, offline]);
  const selected = selectChapter(chapters, chapterId, lastChapterId);
  const { snapshot: labelSnapshot, chapterSaved } = useLabelSnapshot(
    projectId, view, selected?.id, selected?.title, editorControls,
  );
  useEffect(() => {
    if (!selected) return;
    setLastChapterId(selected.id);
    void cache.setLastChapter(projectId, selected.id);
  }, [projectId, selected?.id]);
  const readOnly = phone && editingChapter !== selected?.id;
  useEffect(() => setEditingChapter(null), [selected?.id]);
  const phoneWriting = phone && editingChapter !== null && editingChapter === selected?.id;
  useEffect(() => {
    if (!phoneWriting) return;
    // Writing starts with nothing over the text, from Edit or turning back to portrait while
    // writing. Closing a panel leaves the chapter as it is.
    closePanel();
  }, [phoneWriting]);
  const [deskBar, setDeskBar] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!phone || !deskBar) return;
    return followDeskBar(deskBar);
  }, [phone, deskBar]);
  // Novels saved on this device before dialects existed have none: US English.
  const dialect: Dialect = detail?.project.dialect ?? "american";
  // The novel's grammar dictionary and ignored problems are shared between
  // devices: fetch them when checks are on, and again after reconnecting to
  // send anything added offline.
  const createdAt = detail?.project.created_at;
  const usesDictionary = grammarOn || Boolean(lensById(lens)?.skipsDictionary);
  useEffect(() => {
    if (!usesDictionary || !createdAt || disconnected) return;
    void syncGrammarLists(projectId, createdAt);
  }, [projectId, usesDictionary, createdAt, disconnected]);

  // History, Notes, Check, Cuts, a link's card or a scene's card: one at a time.
  const { panel, openPanel, togglePanel, closePanel } = useDeskPanel(selected?.id);
  const peek = panel?.kind === "link" ? panel.name : null;
  const peekEntry = panel?.kind !== "link" ? null
    : linkEntries.find((e) => e.id === panel.entryId) ?? index.get(linkKey(panel.name)) ?? null;
  const places = useMemo(() => chapterPlaces(chapters), [chapters]);
  const scenePeek = panel?.kind === "scene" ? panel.id : null;
  const openLink = useCallback((name: string) => openPanel({ kind: "link", name }), [openPanel]);
  /** Show an entry beside the page or the scene cards. */
  const showEntry = (entry: GuideEntry) => openPanel({ kind: "link", name: entry.name, entryId: entry.id });
  const closeHistory = useCallback(() => closePanel("history"), [closePanel]);
  const closeCheck = useCallback(() => closePanel("check"), [closePanel]);
  const cuts = useCuts(projectId, panel?.kind === "cuts", offline || disconnected);
  const focusTools = () => (toolsMenuRef.current ?? moreMenuRef.current)?.querySelector("summary")?.focus();
  const closeCuts = useCallback((returnFocus: boolean) => {
    closePanel("cuts");
    if (returnFocus) focusTools();
  }, [closePanel]);
  const nextNote = useNextNote({
    projectId,
    loaded: detail?.next_note,
    chapterId: selected?.id,
    disconnected,
    say: (message) => cuts.host.say(message, true),
    onClosed: focusTools,
  });
  const insertCut = useCallback((body: string) => {
    const done = editorControls.current?.putBack?.(body) ?? false;
    if (done && phone) closePanel("cuts"); // there the panel covers the page
    return done;
  }, [closePanel, phone]);
  const closePeek = useCallback(() => closePanel("link"), [closePanel]);
  useEffect(() => {
    if (scenePeek === null) return;
    const close = (e: KeyboardEvent) => { if (e.key === "Escape") closePanel("scene"); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [scenePeek, closePanel]);
  // Notes from Analytics and History from AI changes; after useDeskPanel's chapter effect, so opening wins.
  const requestPanel = usePanelRequest(view, chapterId, selected?.id, (kind) => openPanel({ kind }));

  /** The chapter open in Write now, for work that finishes later. */
  const writingIn = useRef<string | undefined>(undefined);
  writingIn.current = view === "write" ? selected?.id : undefined;
  const closeShare = () => { setShareOpen(false); setReadingShareId(null); setFoundFeedback(null); };

  // Open a chapter and select a passage in it, waiting for the editor to load. `occurrence`
  // picks which copy of a passage that appears more than once, as Search counted it.
  const openQuote = (chapterId: string, quote: string, occurrence?: number): Promise<boolean> => {
    if (selected?.id !== chapterId) {
      keepPlace();
      navigate(projectId, chapterId);
    }
    return new Promise((resolve) => {
      const started = Date.now();
      const attempt = () => {
        const ready = editorControls.current;
        if (ready && ready.reveal(quote, occurrence)) return resolve(true);
        if (Date.now() - started > 4000) return resolve(false);
        window.setTimeout(attempt, 120);
      };
      window.setTimeout(attempt, selected?.id === chapterId ? 0 : 150);
    });
  };

  // A passage asked for in the address: select it, then drop it from the address.
  const loaded = detail !== null;
  useEffect(() => {
    if (!find || !chapterId || !loaded) return;
    if (!setView("write")) return navigate(projectId, chapterId, true);
    void openQuote(chapterId, find, findOccurrence).then(() => navigate(projectId, chapterId, true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [find, findOccurrence, chapterId, loaded]);

  // Keep the URL pointing at a real chapter.
  useEffect(() => {
    if (detail && selected && selected.id !== chapterId) navigate(projectId, selected.id, true);
  }, [detail, selected, chapterId, projectId]);

  const wordsFor = useCallback((c: ChapterMeta) => live[c.id] ?? c.word_count, [live]);
  const bookWords = chapters.reduce((sum, c) => sum + wordsFor(c), 0);
  const sessionWords = useMemo(
    () =>
      Object.entries(sessionStart.current).reduce(
        (sum, [id, start]) => sum + Math.max(0, (live[id] ?? start) - start),
        0,
      ),
    [live],
  );

  useEffect(() => {
    // The lamp is fully lit once today's goal is met, or after 1,000 words in a session.
    const progress = today?.goal ? Math.max(0, today.words) / today.goal : sessionWords / FULL_GLOW_WORDS;
    const glow = 0.35 + 0.65 * Math.min(1, progress);
    document.documentElement.style.setProperty("--glow", glow.toFixed(3));
  }, [sessionWords, today]);

  const onWords = useCallback((id: string, words: number, initial: boolean, notWritten = 0) => {
    if (initial && sessionStart.current[id] === undefined) sessionStart.current[id] = words;
    if (notWritten && sessionStart.current[id] !== undefined) sessionStart.current[id] += notWritten;
    setLive((prev) => (prev[id] === words ? prev : { ...prev, [id]: words }));
  }, []);

  const onSaved = useCallback((id: string, info: SaveResult, replaced?: boolean) => {
    chapterSaved(id, replaced);
    const { today_words, ...meta } = info;
    if (today_words !== undefined) setToday((t) => (t ? { ...t, words: today_words } : t));
    setDetail((d) =>
      d
        ? { ...d, chapters: d.chapters.map((c) => (c.id === id && c.version <= meta.version ? { ...c, ...meta } : c)) }
        : d,
    );
  }, [chapterSaved]);

  const sceneBoard = useSceneBoard({
    projectId,
    listing: sceneListing,
    chapters,
    offline: offline || disconnected,
    attachments,
    setOwnerAttachments,
    onSaved,
    setLive,
    setDetail,
    reload: load,
    initialScene: open?.view === "scenes" ? open.id : null,
  });
  const { selectedScene, setSelectedScene, sceneMove, movingScene } = sceneBoard;
  const { searchText, captureSearchText, onReplaced: onSearchReplaced } = useSearchChapter(onSaved, setLive);

  const onStatus = useCallback((state: SaveState, detail?: string) => setSave({ state, detail }), []);

  const select = useCallback((id: string) => {
    setEditingChapter(null);
    if (drawerOpen) closeDrawer();
    keepPlace();
    navigate(projectId, id);
  }, [closeDrawer, keepPlace, drawerOpen, projectId]);

  const readOn = useReadOn({
    chapters, selectedId: selected?.id, writing: view === "write", wordsFor, openChapter: select,
    needsWriter: save.state === "conflict" || save.state === "error",
  });

  const openSearch = () => {
    captureSearchText(selected, editorControls.current?.text());
    return setView("search");
  };

  const { focus, enterFocus, leaveFocus, stirred, typewriterOn, setTypewriterOn, dimmingOn, setDimmingOn } = useFocusMode({
    writing: view === "write",
    hasChapter: Boolean(selected),
    loaded,
    prepare: () => {
      if (!selected) return false;
      if (view !== "write" && !setView("write")) return false;
      closeDeskMenus();
      if (drawerOpen) setDrawerOpen(false);
      closePanel();
      setEditingChapter(selected.id); // on a phone, open the chapter for writing
      return true;
    },
    cardOpen: peek !== null || scenePeek !== null,
    canReadAloud: view === "write" && Boolean(selected) && readAloudUnavailable(voiceList) === null,
    controls: editorControls,
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isChaptersShortcut(e)) return;
      e.preventDefault();
      // Focus mode has no chapter list, and an open dialog covers it.
      if (e.repeat || focus || document.querySelector("dialog[open]")) return;
      toggleChapters();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [focus, toggleChapters]);

  const reference = useReference({
    projectId,
    detail,
    writingId: selected?.id,
    focus,
    controls: editorControls,
    actions: {
      openChapter: select,
      editEntry: (entry) => {
        if (isSeriesEntry(entry)) openSeriesEntry(entry.id);
        else {
          setEntryId(entry.id);
          changeGuideMap({ on: false });
          setView("bible");
        }
      },
      openEntry,
      linked: (name) => index.get(linkKey(name)),
      offerEntry: openLink,
    },
  });

  const quietBar = useQuietBar(view === "write" && !focus && !phone);

  /** Why a cut can't go back in the open chapter now, or null. */
  const putBackBlocked = !selected ? "Open a chapter to put a cut back."
    : readOnly && !focus ? "You're reading. Choose Edit, then open Cuts again to put one back."
    : save.state === "conflict" ? "Choose a version of this chapter before putting a cut back."
    : save.state === "loading" ? "The chapter is still opening."
    : null;

  const outline = useNovelOutline({ projectId, detail, setDetail, load, selectedId: selected?.id, wordsFor, select });

  // Goes up after a split or a join, for the views that keep their own lists of what's in chapters.
  const [rearranged, setRearranged] = useState(0);
  // What Habits found in Analytics, for coming back to. Its places in chapters are wrong after a split or a join.
  const [habits, setHabits] = useState(keepHabits);
  // How many times the style sheet has opened Spellings. Analytics may be open already, and starts again.
  const [spellingsOpened, setSpellingsOpened] = useState(0);
  const splitJoin = useSplitJoin({
    projectId, detail, setDetail, onWords, onSaved,
    selectedId: selected?.id,
    writing: view === "write",
    controls: editorControls,
    offline: offline || disconnected,
    say: cuts.host.say,
    refresh: async () => {
      captureSearchText(undefined, undefined);
      sceneBoard.forgetSceneMove();
      setRearranged((n) => n + 1);
      setHabits(keepHabits());
      void outline.loadTrash();
      void sceneListing.reloadScenes().catch(() => cache.forgetList("scenes", projectId));
      return fetchNovel().catch(() => false);
    },
  });
  const bookSearch = useBookSearch({ projectId, chapters, currentChapter: searchText, offline: offline || disconnected, refresh: rearranged });
  const rounds = useRevisionRounds({
    projectId, chapters, offline: offline || disconnected, shown: view === "revision", refresh: rearranged, onMilestones: refreshMilestones,
  });
  const { join: joinToNext } = splitJoin;
  const onJoin = useCallback((chapter: ChapterMeta) => {
    // The desk, with the dialog in it, can't be used while the drawer is over it.
    if (drawerOpen) closeDrawer();
    joinToNext(chapter);
  }, [closeDrawer, drawerOpen, joinToNext]);

  const openFromBoard = (id: string) => {
    if (setView("write")) select(id);
  };

  /** Open a match in the text from Search, saying so if it's no longer there. */
  const openMatch = (chapterId: string, quote: string, occurrence: number) => {
    if (!setView("write")) return;
    void openQuote(chapterId, quote, occurrence).then((opened) => {
      if (!opened && writingIn.current === chapterId) cuts.host.say("That passage has changed since you searched. Search again to find it.", true);
    });
  };
  /** Go to something Search found outside the chapters' text. */
  const openFound = (result: PlanMatch, term: string) => {
    const { kind, id, chapter_id } = result;
    const show = (view: View) => { if (setView(view)) setFound({ kind, id }); };
    switch (kind) {
      case "synopsis": return show("board");
      case "scene":
        setSelectedScene(id);
        return void setView("scenes");
      case "note":
        if (!chapter_id) return;
        requestPanel(chapter_id, "notes");
        show("write");
        return select(chapter_id);
      case "feedback":
        setFoundFeedback(id);
        return setShareOpen(true);
      case "entry": case "series_entry": return void openEntry(id);
      case "relationship": {
        // Its lines are on both entries: the novel's own can be changed here.
        const line = relationships.find((r) => r.id === id);
        const own = line && [line.from, line.to].find((end) => entries.some((e) => e.id === end));
        return void (line ? openEntry(own ?? line.from) : setView("bible"));
      }
      case "thread": return show("scenes");
      case "cut":
        if (setView("write")) openPanel({ kind: "cuts", find: { term, id } });
        return;
      case "letter": return show("submissions");
      case "task": return show("tasks");
    }
  };

  /** From the story guide, back to the chapter being written, where the cursor was. */
  const returnToChapter = () => {
    if (!selected) return;
    const back = leftAt.current?.chapterId === selected.id ? leftAt.current.place : null;
    setView("write");
    if (!back) return;
    const start = Date.now();
    const attempt = () => {
      if (editorControls.current?.returnTo(back)) return;
      if (Date.now() - start < 4000) window.setTimeout(attempt, 120);
    };
    window.setTimeout(attempt, 0);
  };

  /** Open a chapter in Write where it was left, if it was open on this visit. */
  const openAtPlace = (id: string): boolean => {
    if (view === "write" && id === selected?.id) return true;
    if (!setView("write")) return false;
    const place = leftPlaces.current.get(id);
    select(id);
    if (!place) return true;
    const start = Date.now();
    const attempt = () => {
      const editor = editorControls.current;
      if (editor?.showing?.() === id && editor.showAt?.(place)) {
        // Ready to write, except on a phone, where chapters open for reading.
        if ((!phone || focus) && document.activeElement === document.body) editor.focus?.();
      } else if (Date.now() - start < 4000) window.setTimeout(attempt, 50);
    };
    window.setTimeout(attempt, 0);
    return true;
  };
  // Goes up when Go to opens a card or a thread: Scenes starts again there, even if it was already open.
  const [plansOpened, setPlansOpened] = useState(0);
  const openPlans = (): boolean => {
    // setView asks only when it changes the view.
    if (view === "scenes" && !mayLeave()) return false;
    if (!setView("scenes")) return false;
    setPlansOpened((n) => n + 1);
    return true;
  };
  const goToPlace = ({ kind, id }: Place): boolean => {
    switch (kind) {
      case "chapter": return openAtPlace(id);
      case "scene":
        if (!openPlans()) return false;
        setSelectedScene(id);
        return true;
      case "thread":
        if (!openPlans()) return false;
        setFound({ kind: "thread", id });
        return true;
      case "entry": return openEntry(id);
      case "series_entry":
        openSeriesEntry(id);
        return true;
      case "view": return id === "search" ? openSearch() : setView(id as View);
      case "novel":
        // Changing novel asks about unsaved edits itself.
        navigate(id);
        return true;
      default: return false;
    }
  };
  const openNow = (): string[] => {
    const shown = placeKey("view", view);
    if (view === "write") return [shown, ...(selected ? [placeKey("chapter", selected.id)] : [])];
    if (view === "scenes") return [shown, ...(found?.kind === "thread" ? [placeKey("thread", found.id)] : selectedScene ? [placeKey("scene", selectedScene)] : [])];
    if (view === "bible" && entryId && !guideMap.on) return [shown, placeKey("entry", entryId)];
    return [shown];
  };
  const goTo = useGoTo({
    projectId, ready: loaded && error === null, chapters, entries, seriesEntries: seriesGuide.entries, current: openNow(),
    onGo: (place) => {
      if (!goToPlace(place)) return false;
      if (focus && place.kind !== "chapter") leaveFocus();
      return true;
    },
    onOpen: () => {
      closeDeskMenus();
      if (drawerOpen) closeDrawer();
    },
  });
  // Searched once Search is open, as it takes the open chapter's text with it.
  const [searchFor, setSearchFor] = useState<string | null>(null);
  useEffect(() => {
    if (searchFor === null) return;
    setSearchFor(null);
    void bookSearch.search(searchFor);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchFor]);
  const searchBook = (text: string) => {
    if (!openSearch()) return;
    bookSearch.setQuery(text);
    bookSearch.setOpened(null);
    setSearchFor(text);
  };

  const openScene = (scene: SceneMeta) => {
    if (!scene.chapter_id || scene.passage_index === null) return;
    openPassage(scene.chapter_id, scene.passage_index);
  };
  /** Open a chapter in Write at one of its passages. */
  const openPassage = (chapter: string, index: number) => {
    if (!setView("write")) return;
    select(chapter);
    const start = Date.now();
    const attempt = () => {
      if (editorControls.current?.revealScene(index)) return;
      if (Date.now() - start < 4000) window.setTimeout(attempt, 120);
    };
    window.setTimeout(attempt, 150);
  };

  if (error) {
    return (
      <div className="screen-message" role="alert">
        <p>This novel didn't open.</p>
        <p className="screen-message-detail">{error}</p>
        <button className="btn" onClick={() => navigate()}>
          Back to your novels
        </button>
      </div>
    );
  }

  if (!detail) return <div className="screen-message">Opening…</div>;

  // The way out when a deferred view's code doesn't load (src/deferred.tsx).
  const backToWrite = (
    <button className="btn btn-quiet" onClick={() => setView("write")}>
      Back to Write
    </button>
  );

  const changeGrammar = (next: Dialect | "off") => {
    if (next === "off") return setGrammarOn(false);
    void outline.changeDialect(next);
    setGrammarOn(true);
  };

  return (
    <div className={`workspace${drawerOpen ? " drawer-open" : ""}${chaptersHidden ? " chapters-hidden" : ""}${focus ? " focus-mode" : ""}${focus && typewriterOn ? " typewriter" : ""}${focus && !stirred ? " focus-calm" : ""}`}>
      <NovelSidebar
        sidebarRef={sidebarRef}
        closeRef={drawerCloseRef}
        drawerOpen={drawerOpen}
        onCloseDrawer={closeDrawer}
        hideRef={hideRef}
        onHide={hideChapters}
        project={detail.project}
        onRename={(title) => void outline.renameProject(title)}
        onTarget={(t) => setDetail((d) => (d ? { ...d, project: { ...d.project, ...t } } : d))}
        bookWords={bookWords}
        milestone={milestones[0]}
        offline={offline}
        chapterList={{
          chapters,
          acts,
          wordsFor,
          selectedId: selected?.id,
          onSelect: select,
          onArrange: (ids, chapterActs) => void outline.arrange(ids, chapterActs),
          onRename: outline.rename,
          onDelete: outline.remove,
          onStartAct: outline.onStartAct,
          onJoin,
          onStatus: outline.setChapterStatus,
          roundDone: rounds.done,
          offline: offline || disconnected,
          onRenameAct: (id, title) => void outline.renameAct(id, title),
          onMoveAct: outline.moveAct,
          onDeleteAct: (act) => void outline.removeAct(act),
          renamingActId: outline.renamingActId,
          onRenamingActDone: outline.doneRenamingAct,
        }}
        onAddChapter={() => void outline.addChapter()}
        onAddAct={outline.addAct}
        trash={outline.trash}
        onRestore={(c) => void outline.restoreChapter(c)}
      />

      <button className="scrim" aria-label="Close chapters" onClick={closeDrawer} tabIndex={-1} />

      <main className="desk" inert={drawerOpen}>
        <Pomodoro open={pomodoroOpen} beside={panel?.kind === "history"} onOpen={openPomodoro} onClose={closePomodoro} />
        <DeskBar
          barRef={setDeskBar}
          drawerToggleRef={drawerToggleRef}
          menuRefs={{ view: viewMenuRef, tools: toolsMenuRef, more: moreMenuRef }}
          closeMenus={closeDeskMenus}
          closeSiblingMenus={closeSiblingMenus}
          layout={{ phone, viewMenu, themeInMore }}
          quiet={quietBar}
          drawerOpen={drawerOpen}
          onOpenDrawer={openChapters}
          view={view}
          onView={setView}
          onGoTo={goTo.show}
          onSearch={openSearch}
          onFocus={enterFocus}
          overdueCount={overdueCount}
          unseenChanges={unseenChanges}
          offline={offline}
          hasChapter={Boolean(selected)}
          phoneEditing={{
            readOnly,
            opening: save.state === "loading",
            onToggle: () => setEditingChapter(readOnly && selected ? selected.id : null),
          }}
          controls={editorControls}
          splitting={{
            blocked: readOnly ? "Choose Edit to split the chapter"
              : save.state === "conflict" ? "Choose a version of this chapter before splitting it"
              : null,
            onSplit: splitJoin.split,
          }}
          round={rounds.done && {
            done: Boolean(selected && rounds.done.has(selected.id)),
            offline: offline || disconnected,
            onToggle: () => {
              if (selected) void rounds.tick(selected.id, !rounds.done?.has(selected.id)).catch((e: Error) => cuts.host.say(e.message));
            },
          }}
          readAloudBlocked={readAloudUnavailable(voiceList)}
          panels={{ open: panel?.kind, onToggle: togglePanel }}
          reference={{ open: reference.open, fits: reference.fits, onToggle: reference.toggle }}
          grammar={{ on: grammarOn, dialect, onChange: changeGrammar }}
          sceneLabels={{ on: sceneLabelsOn, onToggle: () => setSceneLabelsOn((on) => !on) }}
          lens={{ id: lens, onChange: setLens }}
          onNextNote={nextNote.write}
          onPomodoro={openPomodoro}
          onMarkdownShortcuts={() => setMarkdownShortcutsOpen(true)}
          onImport={() => setImportOpen(true)}
          onMilestones={() => {
            setMilestonesOpen(true);
            void refreshMilestones().catch(() => {});
          }}
          onExport={() => setExportOpen(true)}
          onShare={() => setShareOpen(true)}
          onChanges={() => setChangesOpen(true)}
        />

        {view === "write" && !focus && (
          <NextNote next={nextNote} chapters={chapters} selectedId={selected?.id} phone={phone} onOpenChapter={select} />
        )}

        {/* Scenes and Timeline are two looks at one plan, so moving between them isn't a new view. */}
        <div className="view-stage" key={view === "timeline" ? "scenes" : view}>
        {view === "tasks" ? (
          <TasksView projectId={projectId} chapters={chapters} scenes={scenes} scenesError={scenesError} offline={offline || disconnected} refresh={rearranged} foundId={foundId("task")}
            onOpenChapter={openFromBoard} onOpenScene={(id) => { setSelectedScene(id); setView("scenes"); }} />
        ) : view === "submissions" ? (
          <DeferredBoundary name="Submissions" loading="Opening Submissions…" leave={backToWrite}>
          <SubmissionsView projectId={projectId} novelTitle={detail?.project.title ?? ""} dialect={dialect} offline={offline || disconnected}
            onOverdue={setOverdueCount}
            foundLetter={foundId("letter")}
            onOpenMilestone={(id) => {
              void api.milestones(projectId).then((list) => {
                const milestone = list.find((m) => m.id === id);
                if (milestone) setComparison({ milestone, activeText: null });
              }, (e) => alert(describeError(e)));
            }} />
          </DeferredBoundary>
        ) : view === "revision" ? (
          <RevisionPass
            key={rearranged}
            projectId={projectId}
            offline={offline || disconnected}
            rounds={rounds}
            chapters={chapters}
            wordsFor={wordsFor}
            onOpenChapter={openFromBoard}
            onCompare={async (id) => {
              const milestone = (await api.milestones(projectId).catch((e) => { throw new Error(describeError(e)); })).find((m) => m.id === id);
              if (milestone) return setComparison({ milestone, activeText: null });
              void rounds.load();
              throw new Error("This round's milestone has been deleted, so there's nothing to compare.");
            }}
            onOpenQuote={(id, quote) => {
              setView("write");
              return openQuote(id, quote);
            }}
          />
        ) : view === "analytics" ? (
          <DeferredBoundary name="Analytics" loading="Opening Analytics…" leave={backToWrite}>
          <AnalyticsView
            key={`${rearranged}-${spellingsOpened}`}
            projectId={projectId}
            offline={offline || disconnected}
            chapters={chapters}
            entries={linkEntries}
            onOpenPassage={openPassage}
            onOpenQuote={(id, quote, occurrence) => {
              if (setView("write")) void openQuote(id, quote, occurrence);
            }}
            dialect={dialect}
            habits={habits}
            onOpenEcho={(id, quote, occurrence, note) => {
              if (!setView("write")) return;
              setLens("echoes");
              if (note) cuts.host.say(note, true);
              void openQuote(id, quote, occurrence);
            }}
            onOpenChapter={openFromBoard}
            onOpenEntry={openEntry}
            onOpenNotes={(id) => {
              requestPanel(id, "notes");
              openFromBoard(id);
            }}
            milestones={milestones}
            milestonesError={milestonesError}
            targetWords={detail?.project.target_words ?? null}
            onCompareMilestone={(milestone) => setComparison({ milestone, activeText: null, readOnly: true })}
          />
          </DeferredBoundary>
        ) : view === "bible" ? (
          <BibleView
            projectId={projectId}
            entries={entries}
            onEntries={setEntries}
            selectedId={entryId}
            onSelect={setEntryId}
            chapters={chapters}
            onOpenChapter={openFromBoard}
            returnChapter={selected ?? null}
            onReturn={returnToChapter}
            offline={offline}
            attachments={attachments}
            onAttachments={(entryId, next) => setOwnerAttachments({ entry_id: entryId }, next)}
            relationships={relationships}
            relationshipActions={relationshipActions}
            relationshipsLoaded={relationshipsLoaded === true && !entriesLoaded ? null : relationshipsLoaded}
            map={guideMap}
            onMap={changeGuideMap}
            sceneCards={{ scenes, error: scenesError, resolve: resolveName, onOpen: (id) => { if (setView("scenes")) setSelectedScene(id); } }}
            disconnected={disconnected}
            series={seriesGuide}
            onOpenSeriesEntry={openSeriesEntry}
            archived={!!detail?.project.archived_at}
          />
        ) : board ? (
          <Corkboard
            chapters={chapters}
            acts={acts}
            scenes={scenes ?? []}
            wordsFor={wordsFor}
            selectedId={selected?.id}
            foundId={foundId("synopsis")}
            onOpen={openFromBoard}
            onReorder={outline.reorderFromBoard}
            onSynopsis={outline.setSynopsis}
            onStatus={outline.setChapterStatus}
            offline={offline || disconnected}
            onAdd={outline.addChapter}
            attachmentCounts={sceneAttachmentCounts}
          />
        ) : view === "scenes" || view === "timeline" ? (
          scenesError ? (
            <div className="screen-message" role="alert">
              <p>Scene plans didn't load.</p>
              <p className="screen-message-detail">{scenesError}</p>
            </div>
          ) : scenes ? (
            view === "timeline" ? <DeferredBoundary name="Timeline" loading="Opening Timeline…" leave={backToWrite}>
              <TimelineView scenes={scenes} chapters={chapters} offline={offline || disconnected || scenesOffline} attachmentCounts={sceneAttachmentCounts} resolve={resolveName}
              onOpen={openScene} onOpenScenes={() => setView("scenes")} onCard={(scene) => { setSelectedScene(scene.id); setView("scenes"); }} />
            </DeferredBoundary> : <>
            {sceneMove && <p className="check-notice" role="status">Moved {sceneMove.title}{sceneMove.kind === "across" ? ` to ${sceneMove.to.title}` : ""}.{" "}
              <button className="btn btn-quiet" disabled={movingScene || offline || disconnected} onClick={() => void sceneBoard.undoSceneMove()}>Undo</button>
            </p>}
            <ScenePlans
              key={plansOpened}
              listing={sceneListing}
              chapters={chapters}
              offline={offline || disconnected || scenesOffline}
              selectedId={selectedScene}
              onSelect={setSelectedScene}
              foundThread={foundId("thread")}
              onAddThread={sceneBoard.addThread}
              onEditThread={sceneBoard.editThread}
              onReorderThreads={sceneBoard.reorderThreads}
              onDeleteThread={sceneBoard.deleteThread}
              openChapterId={selected?.id}
              onEditPayoff={sceneBoard.editPayoff}
              onDeletePayoff={sceneBoard.deletePayoff}
            >
              <SceneBoard
                chapters={chapters}
                acts={acts}
                scenes={scenes}
                placeholders={placeholders}
                projectId={projectId}
                offline={offline || disconnected || scenesOffline}
                selectedId={selectedScene}
                moving={movingScene}
                onAdd={sceneBoard.addScene}
                resolve={resolveName}
                guide={{
                  entries: linkEntries, index, seriesTitle: seriesGuide.series?.title, loaded: entriesLoaded,
                  onAdd: addNamed, onShow: showEntry,
                }}
                onUpdate={sceneBoard.updateScene}
                threads={threads}
                onAddThread={sceneBoard.addThread}
                payoffs={payoffs}
                onAddPayoff={sceneBoard.addPayoff}
                onDelete={(scene) => void sceneBoard.deleteScene(scene)}
                onMove={(chapterId, sceneIds, movedId) => void sceneBoard.reorderScenes(chapterId, sceneIds, movedId)}
                onMoveAcross={(scene, chapterId, beforePassageIndex) => void sceneBoard.moveAcrossChapters(scene, chapterId, beforePassageIndex)}
                onOpen={openScene}
                attachments={attachments}
                onAttachments={(sceneId, next) => setOwnerAttachments({ scene_id: sceneId }, next)}
              />
            </ScenePlans>
            </>
          ) : <div className="screen-message">Loading scene plans…</div>
        ) : view === "search" ? (
          <SearchPanel
            search={bookSearch}
            chapters={chapters}
            currentChapter={searchText}
            refresh={rearranged}
            onReplaced={onSearchReplaced}
            onOpen={openMatch}
            onOpenResult={openFound}
          />
        ) : selected && (
          <ChapterEditor
            key={`${selected.id}:${splitJoin.reopened}`}
            onOpenReading={(shareId) => { setReadingShareId(shareId); setShareOpen(true); }}
            chapterId={selected.id}
            title={selected.title}
            knownVersion={selected.version}
            onWords={onWords}
            onSaved={onSaved}
            onStatus={onStatus}
            historyOpen={panel?.kind === "history"}
            onCloseHistory={closeHistory}
            notesOpen={panel?.kind === "notes"}
            foundNote={foundId("note")}
            offline={offline || disconnected}
            readOn={readOn}
            cuts={cuts.host}
            onOpenNotes={() => openPanel({ kind: "notes" })}
            onCloseNotes={() => closePanel("notes")}
            entries={linkEntries}
            onOpenLink={openLink}
            labelSnapshot={labelSnapshot?.chapterId === selected.id ? labelSnapshot : null}
            sceneLabelsOn={sceneLabelsOn && !focus}
            onOpenScene={(scene) => openPanel({ kind: "scene", id: scene.id })}
            grammarOn={grammarOn}
            dialect={dialect}
            projectId={projectId}
            readOnly={readOnly && !focus}
            plainText={phone && !(readOnly && !focus)}
            typewriter={focus && typewriterOn}
            dimming={focus && dimmingOn}
            // For revising, so out of the way in Focus mode and while writing on a phone.
            lens={focus || (phone && !readOnly) ? null : lens}
            onLensOff={() => setLens(null)}
            beside={reference.shown && (
              <ReferencePane
                {...reference.pane}
                entries={entries}
                seriesEntries={seriesGuide.entries}
                seriesTitle={seriesGuide.series?.title}
                linkEntries={linkEntries}
                entriesLoaded={entriesLoaded}
                relationships={relationships}
                attachments={attachments}
                covered={panel !== null}
              />
            )}
            controls={editorControls}
          />
        )}
        </div>

        {view === "write" && panel?.kind === "check" && selected && (
          <CheckPanel
            projectId={projectId}
            chapter={selected}
            chapters={chapters}
            wordsFor={wordsFor}
            entries={entries}
            controls={editorControls}
            offline={offline}
            tab={checkTab}
            onTab={setCheckTab}
            onOpenQuote={openQuote}
            onEntryCreated={(entry) => setEntries((list) => [...list, entry])}
            onClose={closeCheck}
          />
        )}

        {view === "write" && panel?.kind === "cuts" && (
          <CutsPanel
            cuts={cuts.cuts}
            loading={cuts.loading}
            error={cuts.error}
            offline={offline || disconnected}
            blocked={putBackBlocked}
            find={panel.find}
            onInsert={insertCut}
            actions={cuts.actions}
            onClose={closeCuts}
          />
        )}
        <CutsNotice notice={cuts.notice} canUndo={!readOnly || focus} onDismiss={cuts.dismiss} />

        {(view === "write" || view === "scenes") && peek !== null && (
          <LinkPeek
            name={peek}
            entry={peekEntry}
            seriesTitle={seriesGuide.series?.title}
            onEditSeries={(e) => openSeriesEntry(e.id)}
            offline={offline}
            attachments={peekEntry ? ownerAttachments(attachments, { entry_id: peekEntry.id }) : []}
            related={{
              relationships,
              entries: linkEntries,
              chapters: places,
              openChapterId: view === "write" ? selected?.id : undefined,
              onShowEntry: (id) => {
                const entry = linkEntries.find((e) => e.id === id);
                if (entry) showEntry(entry);
              },
              onOpenEntry: openEntry,
            }}
            onEdit={(e) => openEntry(e.id)}
            onCreate={createFromLink}
            onKeepOpen={view === "write" && reference.fits && !focus ? (e) => {
              closePeek();
              reference.show({ kind: "entry", id: e.id });
            } : undefined}
            onClose={closePeek}
          />
        )}

        {view === "write" && scenePeek !== null && (
          <ScenePeek
            scene={peekScene(labelSnapshot, selected?.id, scenePeek)}
            onClose={() => closePanel("scene")}
            onOpenScenes={() => setView("scenes")}
          />
        )}

        {goTo.open && <GoToDialog goTo={goTo} onSearch={searchBook} />}
        {splitJoin.dialog}
        {exportOpen && <ExportDialog detail={detail} onClose={() => setExportOpen(false)} onDecideSpellings={(found) => {
          if (!setView("analytics")) return;
          setHabits(keepForSpellings(habits, found));
          setSpellingsOpened((n) => n + 1);
        }} />}
        {markdownShortcutsOpen && <MarkdownShortcutsDialog onClose={() => setMarkdownShortcutsOpen(false)} />}
        <MilestoneDialogs
          projectId={projectId}
          detail={detail}
          milestones={milestoneState}
          open={milestonesOpen}
          onClose={() => setMilestonesOpen(false)}
          writingId={view === "write" ? selected?.id : undefined}
          saveState={save.state}
          editorControls={editorControls}
          load={load}
        />
        {changesOpen && (
          <ClaudeChangesDialog
            projectId={projectId}
            chapterIds={new Set(chapters.map((c) => c.id))}
            entryIds={new Set(entries.map((e) => e.id))}
            onOpenChapter={(id, withHistory) => {
              if (!setView("write")) return;
              setChangesOpen(false);
              const showing = id === selected?.id;
              if (withHistory && !showing) requestPanel(id, "history");
              select(id);
              if (withHistory && showing) openPanel({ kind: "history" });
            }}
            onOpenEntry={(id) => {
              if (openEntry(id)) setChangesOpen(false);
            }}
            onOpenScenes={() => {
              setChangesOpen(false);
              setView("scenes");
            }}
            onSeen={markSeen}
            onClose={() => setChangesOpen(false)}
          />
        )}
        {importOpen && (
          <ImportDialog
            project={{ id: projectId, title: detail.project.title }}
            onClose={() => setImportOpen(false)}
            onImported={(result) => {
              setImportOpen(false);
              load();
              navigate(projectId, result.firstChapterId);
            }}
          />
        )}
        {shareOpen && (
          <ShareDialog
            projectId={projectId}
            chapters={detail.chapters}
            projectTitle={detail.project.title}
            initialReading={readingShareId}
            foundComment={foundFeedback}
            onOpenPassage={(chapterId, quote) => { closeShare(); if (setView("write")) void openQuote(chapterId, quote); }}
            onClose={closeShare}
          />
        )}

        {focus && selected && (
          <FocusBar
            save={save}
            words={{ chapter: wordsFor(selected), session: sessionWords, today }}
            stirred={stirred}
            dimmingOn={dimmingOn}
            onDimming={() => setDimmingOn((on) => !on)}
            typewriterOn={typewriterOn}
            onTypewriter={() => setTypewriterOn((on) => !on)}
            onPomodoro={openPomodoro}
            onLeave={leaveFocus}
          />
        )}

        <DeskStatus
          writing={view === "write"}
          phone={phone}
          save={save}
          words={{ chapter: selected ? wordsFor(selected) : null, book: bookWords, session: sessionWords, today }}
        />
      </main>
    </div>
  );
}

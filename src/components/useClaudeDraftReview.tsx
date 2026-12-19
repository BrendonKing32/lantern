import { useEffect, useState, type ReactNode, type RefObject } from "react";
import { api, ApiError, describeError } from "../api";
import { isNetworkError } from "../sync";
import { ClaudeDraftPanel, type DraftView } from "./ClaudeDraftPanel";
import { draftSplitRemembered, rememberDraftSplit, SPLIT_MEDIA } from "../draftSplit";
import type { ClaudeDraft } from "../../shared/types";

export type AcceptMode = "as-drafted" | "replayed";

/**
 * How putting the draft in the chapter ended, when it didn't: a message to show as it is, or the
 * request's error, which the review describes. Nothing when the draft went in.
 */
export type AcceptProblem = { message: string } | { failed: unknown };

interface Options {
  chapterId: string;
  title: string;
  /** True once the chapter has opened. */
  loaded: boolean;
  historyOpen: boolean;
  onCloseHistory: () => void;
  onCloseNotes: () => void;
  /** False once the editor has closed. */
  alive: RefObject<boolean>;
  /** The save session, read as it is now. */
  text: () => string;
  version: () => number;
  dirty: () => boolean;
  inFlight: () => boolean;
  blocked: () => boolean;
  /** A version choice is waiting in the conflict notice. */
  conflict: boolean;
  /** Save the chapter now. */
  save: () => void;
  /**
   * Put the draft in the chapter. Owned by the save session, since it replaces the chapter.
   * Calls `accepted` once the server has taken the draft, at the moment the review should close.
   */
  accept: (mode: AcceptMode, expectedText: string, draft: ClaudeDraft, accepted: () => void) => Promise<AcceptProblem | undefined>;
}

export interface ClaudeDraftReview {
  /** Check for an AI draft of this chapter. */
  refresh: () => Promise<void>;
  /** Close the review. Adding or opening a note, plain text and **History** do. */
  close: () => void;
  /** True when the draft sits beside the chapter, in the chapter pane. */
  splitView: boolean;
  /** The review panel, when open: in the tray, or beside the chapter when `splitView`. */
  panel: ReactNode;
  /** The **AI draft** notice above the chapter title, while a draft waits unopened. */
  notice: ReactNode;
}

/**
 * The AI draft of this chapter, if the connector has made one, and its review: the notice, the
 * panel in the tray or side by side, and discarding it. Accepting goes through `accept`.
 * Its effects run in this order: close on **History**, then follow whether side by side fits.
 */
export function useClaudeDraftReview({
  chapterId, title, loaded, historyOpen, onCloseHistory, onCloseNotes, alive,
  text, version, dirty, inFlight, blocked, conflict, save, accept,
}: Options): ClaudeDraftReview {
  const [claudeDraft, setClaudeDraft] = useState<ClaudeDraft | null>(null);
  const [draftOpen, setDraftOpen] = useState(false);
  const [draftView, setDraftView] = useState<DraftView>("original");
  const [draftSplit, setDraftSplit] = useState(draftSplitRemembered);
  const [splitFits, setSplitFits] = useState(() => window.matchMedia(SPLIT_MEDIA).matches);
  const [draftBusy, setDraftBusy] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);

  // The AI draft of this chapter, if the connector has made one. It sits
  // beside the chapter and never changes the text on screen by itself.
  const refreshDraft = async () => {
    try {
      const d = await api.claudeDraft(chapterId);
      if (!alive.current) return;
      setClaudeDraft((old) => (old?.version === d?.version && old?.updated_at === d?.updated_at && old?.base_text === d?.base_text ? old : d));
      if (!d) setDraftOpen(false);
    } catch {
      // Offline or signed out: the next check tries again.
    }
  };

  useEffect(() => {
    if (historyOpen) setDraftOpen(false);
  }, [historyOpen]);

  useEffect(() => {
    const media = window.matchMedia(SPLIT_MEDIA);
    const onChange = () => setSplitFits(media.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  const openDraft = () => {
    onCloseHistory();
    onCloseNotes();
    setDraftError(null);
    setDraftView("original");
    setDraftOpen(true);
    if (dirty()) save();
  };

  const draftFailed = (e: unknown, action: string) => {
    if (isNetworkError(e)) setDraftError(`${action} the AI draft needs a connection. Your chapter hasn't changed.`);
    else setDraftError(describeError(e));
    if (e instanceof ApiError && (e.status === 404 || e.data?.code === "draft_changed")) void refreshDraft();
  };

  const acceptDraft = async (mode: AcceptMode, expectedText: string) => {
    const d = claudeDraft;
    if (!d || blocked() || draftBusy) return;
    setDraftBusy(true);
    setDraftError(null);
    try {
      const problem = await accept(mode, expectedText, d, () => {
        setClaudeDraft(null);
        setDraftOpen(false);
      });
      if (problem && "message" in problem) setDraftError(problem.message);
      else if (problem) draftFailed(problem.failed, "Accepting");
    } finally {
      if (alive.current) setDraftBusy(false);
    }
  };

  const discardDraft = async () => {
    if (draftBusy) return;
    setDraftBusy(true);
    setDraftError(null);
    try {
      await api.discardClaudeDraft(chapterId);
      if (!alive.current) return;
      setClaudeDraft(null);
      setDraftOpen(false);
    } catch (e) {
      draftFailed(e, "Discarding");
    } finally {
      if (alive.current) setDraftBusy(false);
    }
  };

  const draftShown = draftOpen && claudeDraft !== null && loaded;
  const splitView = draftShown && draftSplit && splitFits;
  const panel = draftShown && (
    <ClaudeDraftPanel
      title={title}
      draft={claudeDraft}
      chapterText={text()}
      chapterChanged={claudeDraft.base_version !== version() || dirty()}
      blockedBy={conflict ? "Choose a version in the notice first." : dirty() || inFlight()
        ? "Your latest writing must be saved before accepting." : null}
      busy={draftBusy}
      error={draftError}
      onAccept={(mode, expectedText) => void acceptDraft(mode, expectedText)}
      onDiscard={() => void discardDraft()}
      onClose={() => setDraftOpen(false)}
      view={draftView}
      onViewChange={setDraftView}
      split={splitView}
      onSplit={splitFits ? (on) => {
        setDraftSplit(on);
        rememberDraftSplit(on);
      } : undefined}
    />
  );

  const notice = claudeDraft && !draftOpen && (
    <div className="claude-draft-notice" role="status">
      <p>
        <strong>AI draft</strong> of this chapter is waiting
        ({claudeDraft.word_count.toLocaleString()} words). It isn't part of your chapter until you accept it.
      </p>
      <button className="btn" onClick={openDraft}>
        Review draft
      </button>
    </div>
  );

  return { refresh: refreshDraft, close: () => setDraftOpen(false), splitView, panel, notice };
}

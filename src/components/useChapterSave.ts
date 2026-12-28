import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { EditorView, ViewUpdate } from "@codemirror/view";
import { api, ApiError, describeError } from "../api";
import { DraftOwnershipError, drafts } from "../local";
import { isNetworkError, loadChapter, moveRetryDelay, openEditors, rememberSaved } from "../sync";
import { refreshChapter } from "../chapterRefresh";
import { countWords, movedWordsToSend } from "../../shared/wordcount";
import { replayDraft } from "../../shared/draftReplay";
import { minimalChange } from "../minimalChange";
import { wordsChanged } from "../movedWords";
import { EditorWordCount } from "../editorWordCount";
import { waitForChapterActivity } from "../chapterActivity";
import type { AcceptMode, AcceptProblem } from "./useClaudeDraftReview";
import type { ChapterWithContent, ClaudeDraft, SaveResult } from "../../shared/types";
import type { HeldText, SaveState } from "./editorControls";

interface Options {
  chapterId: string;
  knownVersion: number;
  onWords: (chapterId: string, words: number, initial: boolean, notWritten?: number) => void;
  onSaved: (chapterId: string, info: SaveResult, replaced?: boolean) => void;
  onStatus: (state: SaveState, detail?: string) => void;
  onCloseHistory: () => void;
  /** The chapter's CodeMirror view, for putting text saved elsewhere on screen. */
  view: RefObject<EditorView | null>;
  /** Check for an AI draft of this chapter (the AI draft review's `refresh`). */
  refreshDraft: () => void;
}

/** How often an open chapter checks for changes saved elsewhere (another device) and for an AI draft. */
const REFRESH_INTERVAL = 30_000;

const SAVE_DELAY = 1200;
const RETRY_DELAY = 5000;
const WORD_COUNT_DELAY = 150;

/**
 * The chapter's save session: its text and version, the local draft, autosave and retries, loading
 * (with the unmount flush), picking up text saved elsewhere, the version choice, restoring from
 * **History**, saving for a milestone and putting an accepted AI draft in the chapter.
 * Its effects run in this order: load, then the check for changes saved elsewhere.
 * `status()` re-renders the component that calls it, so the AI draft panel reads the session fresh.
 */
export function useChapterSave({
  chapterId,
  knownVersion,
  onWords,
  onSaved,
  onStatus,
  onCloseHistory,
  view,
  refreshDraft,
}: Options) {
  const [initialDoc, setInitialDoc] = useState<string | null>(null);
  const [editorKey, setEditorKey] = useState(0);
  const [conflict, setConflict] = useState<ChapterWithContent | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [, refreshDraftReview] = useState(0);

  const text = useRef("");
  const version = useRef(0);
  const dirty = useRef(false);
  const pendingRevised = useRef(0);
  const pendingMoved = useRef(0); // words moved, not written, since the last save; negative when taken out
  const unreportedMoved = useRef(0); // the part of them `onWords` hasn't been told about
  const revisionEpoch = useRef(0);
  const draftGeneration = useRef(crypto.randomUUID());
  const revisionToken = useRef<string | undefined>(undefined);
  const replacementBase = useRef<string | undefined>(undefined);
  const editSerial = useRef(0);
  const inFlight = useRef(false);
  const saveAgain = useRef(false);
  const draftStorageFailed = useRef(false);
  const blocked = useRef(false); // true while a conflict waits for a decision
  const timer = useRef<number | undefined>(undefined);
  const wordCountTimer = useRef<number | undefined>(undefined);
  const wordCount = useRef<EditorWordCount | null>(null);
  const alive = useRef(true);
  const opened = useRef(false); // the chapter's text has loaded
  const applyingRemote = useRef(false); // set while text saved elsewhere is put on screen
  const refreshing = useRef(false);
  // Set when the next save replaces text the writer may want back.
  const keepCopy = useRef<"restore" | "conflict" | undefined>(undefined);

  // Keep the latest callbacks without re-running effects.
  const cb = useRef({ onWords, onSaved, onStatus });
  cb.current = { onWords, onSaved, onStatus };
  const reportWords = () => {
    const moved = unreportedMoved.current;
    unreportedMoved.current = 0;
    cb.current.onWords(chapterId, wordCount.current?.count() ?? countWords(text.current), false, moved);
  };
  const flushWordCount = () => {
    window.clearTimeout(wordCountTimer.current);
    wordCountTimer.current = undefined;
    reportWords();
  };
  const scheduleWordCount = () => {
    window.clearTimeout(wordCountTimer.current);
    wordCountTimer.current = window.setTimeout(() => {
      wordCountTimer.current = undefined;
      reportWords();
    }, WORD_COUNT_DELAY);
  };
  const status = (s: SaveState, detail?: string) => {
    if (alive.current) {
      cb.current.onStatus(s, detail);
      refreshDraftReview((n) => n + 1);
    }
  };

  const saveRef = useRef<() => Promise<void>>(async () => {});
  const schedule = useCallback((ms: number) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void saveRef.current(), ms);
  }, []);

  const persistDraft = (content: string, baseVersion: number) => {
    void drafts.write(chapterId, content, baseVersion, pendingRevised.current, keepCopy.current, draftGeneration.current, replacementBase.current, revisionToken.current, pendingMoved.current).then(
      () => {
        draftStorageFailed.current = false;
      },
      (error) => {
        draftStorageFailed.current = true;
        if (error instanceof DraftOwnershipError) {
          blocked.current = true;
          status("error", `${error.message} Keep this page open to protect your unsaved writing.`);
          return;
        }
        status(
          "error",
          "This draft isn't saved on this device. Keep this page open while Lantern retries the server save.",
        );
        void saveRef.current();
      },
    );
  };

  saveRef.current = async () => {
    if (!dirty.current || blocked.current) return;
    // A retry left over from a closed editor stops once the chapter is open again: the new
    // editor took over the draft and saves it, so a second save would meet it as a conflict.
    if (!alive.current && openEditors.has(chapterId)) return;
    if (inFlight.current) {
      saveAgain.current = true;
      return;
    }
    inFlight.current = true;
    await waitForChapterActivity(chapterId);
    if (blocked.current) {
      inFlight.current = false;
      return;
    }
    status("saving");
    const replaced = !!keepCopy.current;
    const content = replaced ? (replacementBase.current ?? text.current) : text.current;
    const sentRevised = replaced ? 0 : pendingRevised.current;
    const sentMoved = replaced ? 0 : movedWordsToSend(pendingMoved.current);
    const sentSerial = editSerial.current;
    const sentEpoch = revisionEpoch.current;
    const sentReason = keepCopy.current;
    const sentGeneration = draftGeneration.current;
    const sentToken = revisionToken.current;
    const baseVersion = version.current;
    try {
      const res = await api.saveChapter(chapterId, content, baseVersion, { snapshot: sentReason, revised: sentRevised, moved: sentMoved || undefined, keepalive: !alive.current });
      if (revisionEpoch.current === sentEpoch) {
        keepCopy.current = undefined;
        replacementBase.current = undefined;
      }
      version.current = res.version;
      if (revisionEpoch.current === sentEpoch) {
        pendingRevised.current = Math.max(0, pendingRevised.current - sentRevised);
        pendingMoved.current -= sentMoved;
      }
      draftStorageFailed.current = false;
      cb.current.onSaved(chapterId, res, replaced);
      void rememberSaved(chapterId, content, res);
      if (revisionEpoch.current === sentEpoch) void drafts.acknowledge({ chapterId, content, baseVersion, revised: sentRevised, moved: sentMoved, savedAt: 0, generation: sentGeneration, revisionToken: sentToken }, res.version);
      if (editSerial.current === sentSerial && revisionEpoch.current === sentEpoch && keepCopy.current === undefined &&
        text.current === content && pendingRevised.current === 0 && pendingMoved.current === 0) {
        dirty.current = false;
        status("saved");
      } else {
        persistDraft(text.current, version.current);
        saveAgain.current = true;
      }
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        blocked.current = true;
        status("conflict");
        try {
          const server = await api.getChapter(chapterId);
          if (alive.current) setConflict(server);
        } catch {
          blocked.current = false;
          status("offline");
          schedule(RETRY_DELAY);
        }
      } else if (e instanceof ApiError && e.status === 423) {
        saveAgain.current = false;
        status(draftStorageFailed.current ? "error" : "saving",
          draftStorageFailed.current ? "This draft isn't saved on this device. Keep this page open while Lantern retries." : undefined);
        schedule(moveRetryDelay(e));
      } else if (e instanceof ApiError && e.status === 401) {
        if (draftStorageFailed.current) {
          status("error", `This draft isn't saved on this device. ${describeError(e)}`);
        } else {
          status("signedout");
        }
      } else if (e instanceof ApiError && e.status < 500) {
        status(
          "error",
          draftStorageFailed.current
            ? `This draft isn't saved on this device. ${describeError(e)}`
            : describeError(e),
        );
      } else {
        status(
          draftStorageFailed.current ? "error" : "offline",
          draftStorageFailed.current
            ? `This draft isn't saved on this device. ${describeError(e)}`
            : undefined,
        );
        schedule(RETRY_DELAY);
      }
    } finally {
      inFlight.current = false;
      if (saveAgain.current && !blocked.current) {
        saveAgain.current = false;
        if (alive.current) schedule(400);
        else void saveRef.current();
      }
    }
  };

  // Load the chapter, recovering any unsaved local draft. Offline, the copy on
  // this device stands in for the server's.
  useEffect(() => {
    alive.current = true;
    opened.current = false;
    openEditors.add(chapterId);
    let cancelled = false;
    status("loading");

    void (async () => {
      let draft: Awaited<ReturnType<typeof drafts.read>>;
      try {
        await waitForChapterActivity(chapterId);
        if (cancelled) return;
        draft = await drafts.read(chapterId);
        if (draft) {
          if (!await drafts.adopt(draft, draftGeneration.current)) {
            if (!cancelled) {
              setLoadError("This draft changed in another tab. Close that tab, then reload this chapter.");
              status("error", "This draft changed in another tab.");
            }
            return;
          }
          draft = { ...draft, generation: draftGeneration.current };
        }
      } catch {
        if (!cancelled) {
          setLoadError("Lantern couldn't read local drafts on this device. Enable site storage and reload to protect unsaved writing.");
          status("error", "Local draft storage is unavailable.");
        }
        return;
      }
      let ch: ChapterWithContent;
      let offline: boolean;
      try {
        ({ data: ch, offline } = await loadChapter(chapterId, knownVersion));
      } catch (e) {
        if (cancelled) return;
        if (draft && isNetworkError(e)) {
          // Offline with nothing cached but a draft: write on from the draft.
          version.current = draft.baseVersion;
          text.current = draft.content;
          wordCount.current = null;
          pendingRevised.current = draft.revised ?? 0;
          pendingMoved.current = draft.moved ?? 0;
          keepCopy.current = draft.snapshot;
          replacementBase.current = draft.replacementBase;
          revisionToken.current = draft.revisionToken;
          dirty.current = true;
          refreshDraftReview((n) => n + 1);
          opened.current = true;
          setInitialDoc(draft.content);
          cb.current.onWords(chapterId, countWords(draft.content), true);
          status("offline");
          schedule(RETRY_DELAY);
        } else {
          setLoadError(describeError(e));
          status("error", describeError(e));
        }
        return;
      }
      if (cancelled) return;

      if (!offline && ch.version > knownVersion) {
        cb.current.onSaved(chapterId, {
          version: ch.version, word_count: ch.word_count, updated_at: ch.updated_at,
        }, true);
      }
      version.current = ch.version;
      let content = ch.content;
      if (draft && (draft.content !== ch.content || (draft.revised ?? 0) > 0 || (draft.moved ?? 0) !== 0 || draft.snapshot)) {
        content = draft.content;
        pendingRevised.current = draft.revised ?? 0;
        pendingMoved.current = draft.moved ?? 0;
        keepCopy.current = draft.snapshot;
        replacementBase.current = draft.replacementBase;
        revisionToken.current = draft.revisionToken;
        dirty.current = true;
        // Saved elsewhere since this draft was written. Offline we can't be
        // sure, so keep writing; the server will flag it on the next save.
        if (draft.baseVersion !== ch.version && !offline) {
          blocked.current = true;
          setConflict(ch);
        } else {
          version.current = draft.baseVersion;
        }
      } else if (draft) {
        void drafts.clearOwned(chapterId, draftGeneration.current);
      }
      text.current = content;
      wordCount.current = null;
      opened.current = true;
      setInitialDoc(content);
      // Words the draft moved aren't this session's writing, so the session starts from the count
      // without them. Reopened in the same session, the chapter keeps the start it already has.
      cb.current.onWords(chapterId, countWords(ch.content) + pendingMoved.current, true);
      if (content !== ch.content || pendingMoved.current !== 0) cb.current.onWords(chapterId, countWords(content), false);
      if (blocked.current) status("conflict");
      else if (offline) {
        status("offline");
        if (dirty.current) schedule(RETRY_DELAY);
      } else if (dirty.current) {
        status("editing");
        schedule(300);
      } else status("saved");
    })();

    const warn = (ev: BeforeUnloadEvent) => {
      if (dirty.current) ev.preventDefault();
    };
    window.addEventListener("beforeunload", warn);

    return () => {
      cancelled = true;
      alive.current = false;
      openEditors.delete(chapterId);
      window.clearTimeout(timer.current);
      if (wordCountTimer.current !== undefined) flushWordCount();
      window.removeEventListener("beforeunload", warn);
      // Best-effort flush when switching chapters; the local draft covers failure.
      if (dirty.current && !blocked.current && !inFlight.current) void saveRef.current();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chapterId, schedule]);

  // Pick up changes saved elsewhere, such as on another device, while nothing
  // on this screen is unsaved. With unsaved writing the next save meets the
  // newer version and asks which to keep, as before.
  const loaded = initialDoc !== null;
  useEffect(() => {
    if (!loaded) return;
    void refreshDraft();
    const quiet = () => !dirty.current && !inFlight.current && !blocked.current;
    const applyRemote = (server: ChapterWithContent) => {
      version.current = server.version;
      if (server.content !== text.current) {
        const v = view.current;
        if (v && v.state.doc.toString() === text.current) {
          // Replace only what changed, so the cursor and scroll stay put;
          // undo takes the change back out like any other edit.
          applyingRemote.current = true;
          try {
            v.dispatch({ changes: minimalChange(text.current, server.content) });
          } finally {
            applyingRemote.current = false;
          }
        } else {
          setInitialDoc(server.content);
          setEditorKey((k) => k + 1);
        }
        text.current = server.content;
        wordCount.current = null;
        flushWordCount();
      }
      const info = { version: server.version, word_count: server.word_count, updated_at: server.updated_at };
      cb.current.onSaved(chapterId, info, true);
      void rememberSaved(chapterId, server.content, info);
    };
    const check = async () => {
      if (document.visibilityState !== "visible") return;
      void refreshDraft();
      if (refreshing.current || !quiet()) return;
      refreshing.current = true;
      try {
        await refreshChapter(chapterId, {
          quiet: () => alive.current && quiet(),
          version: () => version.current,
          apply: applyRemote,
          signedOut: () => { if (alive.current) status("signedout"); },
        });
      } finally {
        refreshing.current = false;
      }
    };
    const onVisible = () => void check();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    const poll = window.setInterval(onVisible, REFRESH_INTERVAL);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
      window.clearInterval(poll);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chapterId, loaded]);

  const handleChange = useCallback(
    (value: string, update: ViewUpdate) => {
      if (applyingRemote.current) return; // already saved; not the writer's typing
      const { revised, moved } = wordsChanged(update);
      pendingRevised.current += revised;
      pendingMoved.current += moved;
      unreportedMoved.current += moved;
      editSerial.current++;
      text.current = value;
      if (wordCount.current?.doc === update.startState.doc) {
        wordCount.current.update(update.changes, update.state.doc);
      } else {
        wordCount.current = new EditorWordCount(update.state.doc);
      }
      dirty.current = true;
      persistDraft(value, version.current);
      scheduleWordCount();
      if (!blocked.current) {
        cb.current.onStatus("editing");
        schedule(SAVE_DELAY);
      }
    },
    [chapterId, schedule],
  );

  const keepMine = () => {
    if (!conflict) return;
    version.current = conflict.version;
    blocked.current = false;
    dirty.current = true;
    keepCopy.current = "conflict"; // the other device's text goes into history
    replacementBase.current = text.current;
    pendingRevised.current = 0;
    pendingMoved.current = 0;
    revisionEpoch.current++;
    revisionToken.current = crypto.randomUUID();
    persistDraft(text.current, version.current);
    setConflict(null);
    void saveRef.current();
  };

  const useTheirs = () => {
    if (!conflict) return;
    const previousGeneration = draftGeneration.current;
    version.current = conflict.version;
    text.current = conflict.content;
    wordCount.current = null;
    dirty.current = false;
    pendingRevised.current = 0;
    // The moves that weren't saved go with the text they were in, so the session count drops them too.
    unreportedMoved.current -= pendingMoved.current;
    pendingMoved.current = 0;
    revisionEpoch.current++;
    revisionToken.current = crypto.randomUUID();
    keepCopy.current = undefined;
    replacementBase.current = undefined;
    blocked.current = false;
    void drafts.clearOwned(chapterId, previousGeneration);
    setInitialDoc(conflict.content);
    setEditorKey((k) => k + 1);
    flushWordCount();
    cb.current.onSaved(chapterId, {
      version: conflict.version,
      word_count: conflict.word_count,
      updated_at: conflict.updated_at,
    }, true);
    setConflict(null);
    status("saved");
  };

  // Put an earlier version back. The text it replaces is kept in history, so a
  // restore can itself be undone.
  const restore = async (content: string) => {
    if (blocked.current) return;
    text.current = content;
    wordCount.current = null;
    dirty.current = true;
    pendingRevised.current = 0;
    pendingMoved.current = 0;
    revisionEpoch.current++;
    revisionToken.current = crypto.randomUUID();
    keepCopy.current = "restore";
    replacementBase.current = content;
    persistDraft(content, version.current);
    setInitialDoc(content);
    setEditorKey((k) => k + 1);
    flushWordCount();
    onCloseHistory();
    window.clearTimeout(timer.current);
    await saveRef.current();
  };

  const saveForMilestone = async () => {
    await waitForChapterActivity(chapterId);
    await saveRef.current();
    await waitForChapterActivity(chapterId);
    if (dirty.current || blocked.current || inFlight.current) {
      throw new Error("Open this chapter and resolve its save before trying again.");
    }
  };

  // Save everything, then stop saving and refreshing while the server splits or joins the chapter.
  // Words typed all the same are kept as a draft, which meets the new version as a conflict.
  const hold = async (): Promise<HeldText> => {
    if (!opened.current) throw new Error("The chapter is still opening. Try again once its text is here.");
    const unsaved = "Your latest writing isn't saved yet. Try again once it says Saved.";
    try {
      await saveForMilestone();
    } catch {
      throw new Error(unsaved);
    }
    if (dirty.current || blocked.current || inFlight.current) throw new Error(unsaved);
    window.clearTimeout(timer.current);
    if (wordCountTimer.current !== undefined) flushWordCount();
    blocked.current = true;
    const serial = editSerial.current;
    let held = true;
    return {
      text: text.current,
      version: version.current,
      unchanged: () => editSerial.current === serial && !dirty.current,
      release: () => {
        if (!held) return;
        held = false;
        blocked.current = false;
        if (dirty.current && alive.current) schedule(SAVE_DELAY);
      },
    };
  };

  // Put the AI draft in the chapter. Unsaved writing is saved first, so the
  // server can keep it in History before the draft replaces it. The review
  // around it (busy, errors, closing) is in useClaudeDraftReview.
  const acceptDraft = async (
    mode: AcceptMode, expectedText: string, d: ClaudeDraft, accepted: () => void,
  ): Promise<AcceptProblem | undefined> => {
    window.clearTimeout(timer.current);
    if (dirty.current) await saveRef.current();
    if (dirty.current || inFlight.current || blocked.current) {
      return { message: "Your latest writing isn't saved yet. Accept the draft once it says Saved." };
    }
    const before = text.current;
    const beforeSerial = editSerial.current;
    const currentMode = d.base_version === version.current ? "as-drafted" : "replayed";
    if (mode !== currentMode || (mode === "replayed" && replayDraft(before, d.ops).text !== expectedText)) {
      return { message: "The chapter changed while you were reviewing. Look it over again." };
    }
    blocked.current = true; // no saves while the chapter is being replaced
    let res: ChapterWithContent;
    try {
      res = await api.acceptClaudeDraft(chapterId, version.current, d.version, mode, expectedText);
    } catch (e) {
      blocked.current = false;
      if (dirty.current) schedule(SAVE_DELAY);
      return { failed: e };
    }
    const info = { version: res.version, word_count: res.word_count, updated_at: res.updated_at };
    version.current = res.version;
    cb.current.onSaved(chapterId, info);
    void rememberSaved(chapterId, res.content, info);
    accepted();
    if (!alive.current) return;
    if (editSerial.current !== beforeSerial) {
      // Typed while the draft went in: ask which to keep, as for another device.
      status("conflict");
      setConflict(res);
      return;
    }
    blocked.current = false;
    text.current = res.content;
    wordCount.current = null;
    dirty.current = false;
    void drafts.clearOwned(chapterId, draftGeneration.current);
    setInitialDoc(res.content);
    setEditorKey((k) => k + 1);
    // AI words aren't this session's writing.
    window.clearTimeout(wordCountTimer.current);
    wordCountTimer.current = undefined;
    const words = countWords(res.content);
    cb.current.onWords(chapterId, words, false, words - countWords(before) + unreportedMoved.current);
    unreportedMoved.current = 0;
    status("saved");
  };

  return {
    initialDoc,
    editorKey,
    conflict,
    loadError,
    alive,
    text: () => text.current,
    version: () => version.current,
    dirty: () => dirty.current,
    inFlight: () => inFlight.current,
    blocked: () => blocked.current,
    save: () => void saveRef.current(),
    handleChange,
    keepMine,
    useTheirs,
    restore,
    saveForMilestone,
    hold,
    accept: acceptDraft,
  };
}

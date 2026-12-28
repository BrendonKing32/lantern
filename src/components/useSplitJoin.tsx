import { useCallback, useEffect, useRef, useState, type Dispatch, type ReactNode, type RefObject, type SetStateAction } from "react";
import { api, ApiError, describeError } from "../api";
import { cache } from "../local";
import { navigate } from "../router";
import {
  afterJoin, afterSplit, holdChapters, needsConnection, NOWHERE_TO_SPLIT, planJoin, planSplit, refillChapters, sendChange,
  type Action, type HeldChapter, type JoinPlan, type Outcome, type SplitPlan,
} from "../splitJoin";
import { countWords } from "../../shared/wordcount";
import type { ChapterMeta, ProjectDetail, SaveResult } from "../../shared/types";
import type { EditorControls } from "./editorControls";
import { JoinChaptersDialog, SplitChapterDialog, type Progress } from "./SplitJoinDialog";

interface Options {
  projectId: string;
  detail: ProjectDetail | null;
  setDetail: Dispatch<SetStateAction<ProjectDetail | null>>;
  /** The chapter the novel is at. */
  selectedId: string | undefined;
  /** Whether its editor is on screen. */
  writing: boolean;
  controls: RefObject<EditorControls | null>;
  offline: boolean;
  /** Show a message over the desk. A passing one goes by itself. */
  say: (message: ReactNode, passing?: boolean) => void;
  onWords: (id: string, words: number, initial: boolean, notWritten?: number) => void;
  onSaved: (id: string, info: SaveResult, replaced?: boolean) => void;
  /** Fetch everything else that shows chapters again. False if the server couldn't be reached. */
  refresh: () => Promise<boolean>;
}

type Open = { held: HeldChapter[] } & (
  | { action: "split"; plan: SplitPlan; newId: string }
  | { action: "join"; plan: JoinPlan }
);

const READY: Progress = { busy: false, locked: false, error: null };
const saveInfo = ({ version, word_count, updated_at }: ChapterMeta): SaveResult => ({ version, word_count, updated_at });
/** Length as the editor counts it, where every line ending is one. */
const editorLength = (text: string) => text.replace(/\r\n/g, "\n").length;
const reason = (e: unknown) => (e instanceof ApiError || !(e instanceof Error) ? describeError(e) : e.message);

/**
 * **Split chapter here** and **Join to next chapter**: the dialogs, and what the novel shows
 * afterwards. From before a dialog opens until it closes, its chapters are saved and held, so the
 * open editor can't save the text from before over the result (src/splitJoin.ts).
 */
export function useSplitJoin(options: Options) {
  const latest = useRef(options);
  latest.current = options;
  const { projectId, selectedId, writing } = options;
  const [open, setOpen] = useState<Open | null>(null);
  const [progress, setProgress] = useState<Progress>(READY);
  /** Goes up when the open chapter's text was replaced, to open it again from the server. */
  const [reopened, setReopened] = useState(0);
  const current = useRef<Open | null>(null);
  const working = useRef(false); // preparing, or waiting for an answer
  const request = useRef<(() => Promise<Outcome<unknown>>) | null>(null); // the one no answer came to
  const afterClose = useRef<(() => void) | null>(null); // where to put focus, which an open dialog would refuse
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  useEffect(() => {
    if (open) return;
    afterClose.current?.();
    afterClose.current = null;
  }, [open]);

  const show = (next: Open | null) => {
    current.current = next;
    request.current = null;
    setOpen(next);
    setProgress(READY);
  };
  const release = (held: HeldChapter[]) => held.forEach((item) => item.release());
  const isOpen = (id: string) => latest.current.writing && latest.current.selectedId === id;

  /** A chapter's editor once its text is on screen, other than the one being replaced. Null if it takes too long. */
  const newEditor = async (id: string, old: EditorControls | null): Promise<EditorControls | null> => {
    const started = Date.now();
    while (alive.current && Date.now() - started < 4000) {
      const controls = latest.current.controls.current;
      if (controls && controls !== old && controls.showing?.() === id) return controls;
      await new Promise((resolve) => window.setTimeout(resolve, 50));
    }
    return null;
  };

  /** Save and hold the chapters and work out what the dialog shows, or say why not. */
  const prepare = async (action: Action, list: ChapterMeta[], plan: (held: HeldChapter[]) => Promise<Open | string>) => {
    if (working.current || current.current) return;
    const { say } = latest.current;
    if (latest.current.offline || !navigator.onLine) return say(needsConnection(action));
    working.current = true;
    const nothing = action === "split" ? "Nothing was split." : "Nothing was joined.";
    const at = latest.current.selectedId;
    let held: HeldChapter[] = [];
    try {
      const openId = latest.current.writing ? at : undefined;
      held = await holdChapters(list, openId === undefined ? null : {
        id: openId,
        hold: () => {
          const hold = latest.current.controls.current?.hold;
          if (!hold) throw new Error("The chapter is still opening. Try again once its text is here.");
          return hold();
        },
      });
      const next = await plan(held);
      if (!alive.current || latest.current.selectedId !== at) return release(held);
      if (typeof next === "string") {
        release(held);
        return say(next);
      }
      show(next);
    } catch (e) {
      release(held);
      if (alive.current) say(e instanceof TypeError ? needsConnection(action) : `${nothing} ${reason(e)}`);
    } finally {
      working.current = false;
    }
  };

  const split = () => {
    const chapter = latest.current.detail?.chapters.find((c) => c.id === latest.current.selectedId);
    if (!chapter) return;
    // Back from the menu to the caret, which is also where closing the dialog returns.
    latest.current.controls.current?.focus?.();
    void prepare("split", [chapter], async (held) => {
      const place = latest.current.controls.current?.place();
      const plan = place && await planSplit(held[0].text, place.head, chapter.title);
      return plan ? { action: "split", held, plan, newId: crypto.randomUUID() } : NOWHERE_TO_SPLIT;
    });
  };

  // The memoized chapter rows need this to keep its identity.
  const prepareRef = useRef(prepare);
  prepareRef.current = prepare;
  const join = useCallback((chapter: ChapterMeta) => {
    const { chapters = [] } = latest.current.detail ?? {};
    const index = chapters.findIndex((c) => c.id === chapter.id);
    const next = chapters[index + 1];
    if (index < 0 || !next) return;
    void prepareRef.current("join", [chapters[index], next], async (held) => {
      const { scenes } = await api.scenes(chapter.project_id);
      const [first, second] = held.map((item) => ({ id: item.chapter.id, text: item.text }));
      return { action: "join", held, plan: await planJoin(first, second, scenes) };
    });
  }, []);

  /** Close without a result, leaving the page with whatever the server has. */
  const stop = async (held: HeldChapter[], message: string) => {
    const shown = held.find((item) => isOpen(item.chapter.id));
    const old = latest.current.controls.current;
    const place = shown ? old?.place() : null;
    show(null);
    latest.current.say(message);
    const reached = await latest.current.refresh();
    if (!alive.current) return;
    if (!reached || !shown) return release(held);
    // Opened again, the chapter has the server's text, and keeps any writing as a draft.
    setReopened((n) => n + 1);
    void refillChapters(held.map((item) => item.chapter.id));
    if (place) (await newEditor(shown.chapter.id, old))?.returnTo(place);
  };

  /** Change the novel here and in this device's copy. */
  const setChapters = (change: (list: ChapterMeta[]) => ChapterMeta[]) => {
    const { detail, setDetail } = latest.current;
    if (detail) void cache.setProject({ ...detail, chapters: change(detail.chapters) });
    setDetail((d) => (d ? { ...d, chapters: change(d.chapters) } : d));
  };
  /** The first chapter's text was replaced. Its new count isn't words written or deleted this session. */
  const firstChanged = (before: HeldChapter, now: ChapterMeta) => {
    latest.current.onWords(now.id, now.word_count, false, now.word_count - countWords(before.text));
    latest.current.onSaved(now.id, saveInfo(now), true);
  };

  const didSplit = async (held: HeldChapter[], first: ChapterMeta, second: ChapterMeta) => {
    const old = latest.current.controls.current;
    firstChanged(held[0], first);
    setChapters((list) => afterSplit(list, first, second));
    navigate(projectId, second.id);
    void refillChapters([first.id, second.id]);
    void latest.current.refresh();
    // The dialog stays until there's a page to write on, so nothing typed meanwhile is lost.
    const controls = await newEditor(second.id, old);
    if (!alive.current) return;
    afterClose.current = () => controls?.returnTo({ anchor: 0, head: 0 });
    show(null);
    latest.current.say(<>Split. The rest is in “{second.title}”.</>, true);
  };

  const didJoin = async (held: HeldChapter[], joined: ChapterMeta) => {
    const [first, next] = held;
    const wasNext = latest.current.selectedId === next.chapter.id;
    const shown = isOpen(first.chapter.id) || isOpen(next.chapter.id);
    const old = latest.current.controls.current;
    const place = shown ? old?.place() : null;
    firstChanged(first, joined);
    if (wasNext) navigate(projectId, joined.id, true);
    else if (shown) setReopened((n) => n + 1);
    setChapters((list) => afterJoin(list, joined, next.chapter.id));
    show(null);
    latest.current.say(<>Joined. “{next.chapter.title}” is now at the end of “{joined.title}”.</>, true);
    void refillChapters([joined.id]);
    void latest.current.refresh();
    if (!place) return;
    const controls = await newEditor(joined.id, old);
    if (!controls) return;
    // The caret stays in the same words, which for the second chapter are now further down.
    const shift = wasNext ? Math.max(0, editorLength(controls.text()) - editorLength(next.text)) : 0;
    controls.returnTo({ anchor: place.anchor + shift, head: place.head + shift });
  };

  const submit = async <T,>(send: (again: boolean) => Promise<Outcome<T>>, done: (result: T) => Promise<void>) => {
    const now = current.current;
    if (!now || working.current) return;
    if (latest.current.offline || !navigator.onLine) {
      return setProgress((p) => ({ ...p, error: needsConnection(now.action) }));
    }
    working.current = true;
    const unanswered = request.current;
    const again = unanswered !== null;
    request.current = unanswered ?? (() => send(true));
    setProgress({ busy: true, locked: again, error: null });
    try {
      // Sent again, it's exactly what was sent before, whatever the dialog says now.
      const outcome = (await (unanswered ? unanswered() : send(false))) as Outcome<T>;
      if (!alive.current) return;
      if (outcome.kind === "done") return await done(outcome.result);
      if (outcome.kind === "stopped") return await stop(now.held, outcome.message);
      if (outcome.kind === "refused") request.current = null;
      setProgress({ busy: false, locked: outcome.kind === "unheard", error: outcome.message });
    } finally {
      working.current = false;
    }
  };

  const confirmSplit = (title: string) => {
    if (open?.action !== "split") return;
    const { held, plan, newId } = open;
    const input = { newId, at: plan.at, title, baseVersion: held[0].version };
    const send = (again: boolean) => sendChange("split", held, () => api.splitChapter(held[0].chapter.id, input), again);
    void submit(send, ({ first, second }) => didSplit(held, first, second));
  };
  const confirmJoin = (separator: "break" | "blank") => {
    if (open?.action !== "join") return;
    const { held } = open;
    const [first, next] = held;
    const input = { nextId: next.chapter.id, separator, baseVersions: { first: first.version, next: next.version } };
    const send = (again: boolean) => sendChange("join", held, () => api.joinChapters(first.chapter.id, input), again);
    void submit(send, (joined) => didJoin(held, joined));
  };

  const cancel = () => {
    const now = current.current;
    if (!now || working.current) return;
    if (request.current) {
      const did = now.action === "split" ? "the chapter may have been split" : "the chapters may have been joined";
      return void stop(now.held, `Lantern didn't hear back, so ${did}. Check the chapter list before trying again.`);
    }
    show(null);
    release(now.held);
  };
  const cancelRef = useRef(cancel);
  cancelRef.current = cancel;
  // The browser's Back can leave the chapter while a dialog is open.
  useEffect(() => () => { if (!working.current) cancelRef.current(); }, [selectedId, writing]);

  const dialog = open?.action === "split" ? (
    <SplitChapterDialog title={open.held[0].chapter.title} plan={open.plan} progress={progress} onSplit={confirmSplit} onCancel={cancel} />
  ) : open?.action === "join" ? (
    <JoinChaptersDialog first={open.held[0].chapter.title} next={open.held[1].chapter.title} plan={open.plan} progress={progress}
      onJoin={confirmJoin} onCancel={cancel} />
  ) : null;

  return { split, join, dialog, reopened };
}

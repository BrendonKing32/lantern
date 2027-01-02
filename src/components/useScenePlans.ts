import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { api, ApiError, describeError } from "../api";
import { loadPayoffs, loadScenes, loadThreads } from "../sync";
import { cache } from "../local";
import { deleteConfirm, ownerAttachments, type AttachmentOwner } from "../attachments";
import { arrangeChapterScenes, moveSceneBetweenChapters, SceneMoveError } from "../sceneArrangement";
import type { Attachment, ChapterMeta, Payoff, PlotThread, ProjectDetail, SaveResult, SceneMeta, ScenePlaceholder } from "../../shared/types";
import { withoutPayoff } from "../../shared/payoffs";
import { withoutThread } from "../../shared/plotThreads";
import type { View } from "./views";

/** One of the novel's lists that scene cards name things from: its threads, or its plants and payoffs. */
function useCardList<T>(projectId: string, { load, fetch, keep }: {
  load: (projectId: string) => Promise<{ data: T[] }>; fetch: (projectId: string) => Promise<T[]>; keep: (projectId: string, list: T[]) => Promise<unknown>;
}) {
  /** Null until it loads, or when it can't be had. */
  const [list, setList] = useState<T[] | null>(null);
  /** It can't be had: not from the server, and there's no copy on this device. */
  const [failed, setFailed] = useState(false);
  /** Load it on entry. Returns what to call on leaving. */
  const start = () => {
    let active = true;
    setFailed(false);
    load(projectId).then(({ data }) => { if (active) setList(data); })
      .catch(() => { if (active) { setList(null); setFailed(true); } });
    return () => { active = false; };
  };
  /** Show and keep the server's list, or the one here with the change made if that can't be read. */
  const changed = async (change: (list: T[]) => T[]) => {
    const next = await fetch(projectId).catch(() => change(list ?? []));
    void keep(projectId, next);
    setList(next);
  };
  return { list, setList, failed, start, changed };
}

const THREADS = { load: loadThreads, fetch: api.threads, keep: cache.setThreads };
const PAYOFFS = { load: loadPayoffs, fetch: api.payoffs, keep: cache.setPayoffs };

/**
 * The novel's scene listing, shared by Scenes, Timeline, the Corkboard, To-do and the Story Guide.
 * The novel view calls this once and passes it to each of them, so there is only ever one copy.
 */
export function useSceneListing(projectId: string, view: View) {
  const [scenes, setScenes] = useState<SceneMeta[] | null>(null);
  const [placeholders, setPlaceholders] = useState<ScenePlaceholder[]>([]);
  const { list: threads, setList: setThreads, failed: threadsFailed, start: startThreads, changed: threadsChanged } = useCardList<PlotThread>(projectId, THREADS);
  const { list: payoffs, setList: setPayoffs, failed: payoffsFailed, start: startPayoffs, changed: payoffsChanged } = useCardList<Payoff>(projectId, PAYOFFS);
  const [scenesError, setScenesError] = useState<string | null>(null);
  const [scenesOffline, setScenesOffline] = useState(false);

  // These load on entry, from this device when offline.
  useEffect(() => {
    if (view !== "scenes" && view !== "timeline" && view !== "tasks" && view !== "bible") return;
    let active = true;
    setScenes(null);
    setScenesError(null);
    loadScenes(projectId).then(({ data: { scenes, placeholders }, offline }) => {
      if (active) { setScenes(scenes); setPlaceholders(placeholders); setScenesOffline(offline); }
    }).catch((e) => { if (active) setScenesError(describeError(e)); });
    if (view === "bible") return () => { active = false; };
    // Cards show without the names of their threads and payoffs if these don't load.
    const stop = [startThreads(), startPayoffs()];
    return () => { active = false; stop.forEach((leave) => leave()); };
  }, [projectId, view]);
  // The Corkboard reads the listing too, online only.
  useEffect(() => {
    if (view !== "board") return;
    let active = true;
    api.scenes(projectId).then(({ scenes, placeholders }) => {
      if (active) { setScenes(scenes); setPlaceholders(placeholders); }
    }).catch(() => {});
    return () => { active = false; };
  }, [projectId, view]);

  const threadAdded = (thread: PlotThread) => threadsChanged((list) => [...list, thread]);
  const payoffAdded = (payoff: Payoff) => payoffsChanged((list) => [...list, payoff]);

  /** Take something deleted off the cards on screen and in this device's copy. */
  const unmarkCards = async (without: (scenes: SceneMeta[]) => SceneMeta[]) => {
    setScenes((list) => list && without(list));
    const kept = await cache.scenes(projectId);
    if (kept) await cache.setScenes(projectId, { ...kept, scenes: without(kept.scenes) });
  };
  const threadDeleted = async (id: string) => {
    await unmarkCards((list) => withoutThread(list, id));
    await threadsChanged((list) => list.filter((thread) => thread.id !== id));
  };
  const payoffDeleted = async (id: string) => {
    await unmarkCards((list) => withoutPayoff(list, id));
    await payoffsChanged((list) => list.filter((payoff) => payoff.id !== id));
  };

  const reloadScenes = async () => {
    const listing = await api.scenes(projectId);
    void cache.setScenes(projectId, listing);
    setScenes(listing.scenes);
    setPlaceholders(listing.placeholders);
  };

  return { scenes, setScenes, placeholders, threads, setThreads, threadsFailed, threadsChanged, threadAdded, threadDeleted, payoffs, setPayoffs, payoffsFailed, payoffsChanged, payoffAdded, payoffDeleted, scenesError, setScenesError, scenesOffline, reloadScenes };
}

export type SceneListing = ReturnType<typeof useSceneListing>;

export type SceneMove =
  | { kind: "arrange"; chapter: ChapterMeta; sceneIds: string[]; expectedIds: string[]; title: string }
  | { kind: "across"; from: ChapterMeta; to: ChapterMeta; sceneId: string; passageIndex: number; sourceVersion: number; title: string };

export type ScenePatch = Partial<Pick<SceneMeta, "title" | "summary" | "pov" | "location" | "characters" | "status" | "chapter_id" | "story_time" | "story_duration" | "threads" | "payoffs">> & {
  link?: { passage_index: number }; unlink?: true; confirm?: true;
};

interface SceneBoardInputs {
  projectId: string;
  listing: SceneListing;
  chapters: ChapterMeta[];
  /** Offline, or this device has no connection: moves need one. */
  offline: boolean;
  attachments: Attachment[];
  setOwnerAttachments: (owner: AttachmentOwner, next: Attachment[]) => void;
  onSaved: (id: string, info: SaveResult, replaced?: boolean) => void;
  setLive: Dispatch<SetStateAction<Record<string, number>>>;
  setDetail: Dispatch<SetStateAction<ProjectDetail | null>>;
  /** Reload the novel from the server after a move fails. */
  reload: () => void;
  /** A card to open, such as one just captured. */
  initialScene: string | null;
}

/**
 * The Scenes board's selection, card changes, moves and Undo. It lives with the novel view, so a
 * move's Undo survives a trip to Timeline or Write as it always has.
 */
export function useSceneBoard({
  projectId, listing, chapters, offline, attachments, setOwnerAttachments, onSaved, setLive, setDetail, reload, initialScene,
}: SceneBoardInputs) {
  const { scenes, setScenes, setThreads, setScenesError, reloadScenes, threadsChanged, threadAdded, threadDeleted, setPayoffs, payoffsChanged, payoffAdded, payoffDeleted } = listing;
  const [selectedScene, setSelectedScene] = useState<string | null>(initialScene);
  const [sceneMove, setSceneMove] = useState<SceneMove | null>(null);
  const [movingScene, setMovingScene] = useState(false);
  const sceneMoveBusy = useRef(false);

  const addScene = async (chapterId: string | null): Promise<SceneMeta | null> => {
    try {
      const scene = await api.createScene(projectId, chapterId);
      setScenes((list) => [...(list ?? []), scene]);
      return scene;
    } catch (e) {
      alert(describeError(e));
      return null;
    }
  };

  /** Change a card. With `onSaved`, the saved card shows and `onSaved` runs before the listing reloads. */
  const updateScene = async (scene: SceneMeta, patch: ScenePatch, onSaved?: () => void) => {
    try {
      const saved = await api.updateScene(scene.id, patch);
      if (onSaved) {
        // Only the whole listing knows which card this one's passage was merged into.
        setScenes((list) => list && list.map((card) => card.id === saved.id ? { ...saved, merged_into: card.merged_into } : card));
        onSaved();
      }
      await reloadScenes();
    } catch (e) {
      alert(describeError(e));
      throw e;
    }
  };

  /** Make a plot thread. A refusal is for the card editor to show beside the name. */
  const addThread = async (name: string): Promise<PlotThread> => {
    const thread = await api.createThread(projectId, { name });
    await threadAdded(thread);
    return thread;
  };

  /** Name a clue, secret or promise. A refusal is for the card editor to show beside the name. */
  const addPayoff = async (name: string): Promise<Payoff> => {
    const payoff = await api.createPayoff(projectId, { name });
    await payoffAdded(payoff);
    return payoff;
  };

  /** Change a list on the server, then here. If it had changed elsewhere, show it as it is now and say so. */
  const changeList = async <T>(what: string, changed: (change: (list: T[]) => T[]) => Promise<void>, request: Promise<unknown>, change: (list: T[]) => T[]) => {
    try {
      await request;
    } catch (e) {
      const outOfDate = e instanceof ApiError && (e.status === 404 || e.status === 409) && e.data?.code !== "name_taken";
      if (!outOfDate) throw e;
      await changed((list) => list);
      throw new ApiError(e.status, `The ${what} were changed somewhere else, so this change wasn't made. Check the list and try again.`, e.data);
    }
    await changed(change);
  };
  /** Delete something from a list. One already deleted somewhere else is taken off here too. */
  const deleteFrom = async (request: Promise<unknown>, deleted: () => Promise<void>) => {
    await request.catch((e) => { if (!(e instanceof ApiError && e.status === 404)) throw e; });
    await deleted();
  };

  /** Rename a thread or change its note. `onSaved` runs once the server has the change, before the list reloads. */
  const editThread = (id: string, patch: { name?: string; note?: string }, onSaved?: () => void) => {
    const change = (list: PlotThread[]) => list.map((thread) => thread.id === id ? { ...thread, ...patch } : thread);
    return changeList("threads", threadsChanged, api.updateThread(id, patch).then(() => {
      setThreads((list) => list && change(list));
      onSaved?.();
    }), change);
  };

  /** `ids` is every thread, in its new order. */
  const reorderThreads = (ids: string[]) => changeList<PlotThread>("threads", threadsChanged, api.reorderThreads(projectId, ids),
    (list) => ids.flatMap((id) => list.find((thread) => thread.id === id) ?? []));

  const deleteThread = (id: string) => deleteFrom(api.deleteThread(id), () => threadDeleted(id));

  /** Rename an item, change its note or leave it open. `onSaved` as for a thread. */
  const editPayoff = (id: string, patch: { name?: string; note?: string; left_open?: boolean }, onSaved?: () => void) => {
    const change = (list: Payoff[]) => list.map((payoff) => payoff.id === id ? { ...payoff, ...patch } : payoff);
    return changeList("plants and payoffs", payoffsChanged, api.updatePayoff(id, patch).then(() => {
      setPayoffs((list) => list && change(list));
      onSaved?.();
    }), change);
  };
  const deletePayoff = (id: string) => deleteFrom(api.deletePayoff(id), () => payoffDeleted(id));

  const deleteScene = async (scene: SceneMeta) => {
    const files = ownerAttachments(attachments, { scene_id: scene.id }).length;
    if (!confirm(deleteConfirm(`Delete the scene plan “${scene.title}”?`, files))) return;
    try {
      await api.deleteScene(scene.id);
      // The Worker deletes a card's attachments with it.
      if (files) setOwnerAttachments({ scene_id: scene.id }, []);
      await reloadScenes();
    } catch (e) {
      alert(describeError(e));
    }
  };

  const reorderScenes = async (chapterId: string | null, sceneIds: string[], movedId: string) => {
    if (sceneMoveBusy.current) return;
    const group = (scenes ?? []).filter((scene) => scene.chapter_id === chapterId).sort((a, b) => a.position - b.position);
    const chapter = chapters.find((c) => c.id === chapterId);
    const moved = group.find((scene) => scene.id === movedId);
    if (offline || !moved) return;
    sceneMoveBusy.current = true;
    setMovingScene(true);
    try {
      if (chapter && group.some((scene) => scene.in_text)) {
        const result = await arrangeChapterScenes(chapter, sceneIds, { projectId, sceneIds: group.map((scene) => scene.id) });
        onSaved(chapter.id, result);
        setLive((current) => ({ ...current, [chapter.id]: result.word_count }));
        const cached = await cache.project(projectId);
        if (cached) await cache.setProject({ ...cached, chapters: cached.chapters.map((c) => c.id === chapter.id ? { ...c, ...result } : c) });
        setSceneMove({ kind: "arrange", chapter, sceneIds: group.map((scene) => scene.id), expectedIds: sceneIds, title: moved.title });
      } else {
        await api.reorderScenes(projectId, chapterId, sceneIds);
        setSceneMove(null);
      }
      await reloadScenes();
    } catch (e) {
      alert(e instanceof SceneMoveError ? e.message : describeError(e));
      await reloadScenes().catch((error) => setScenesError(describeError(error)));
    } finally {
      sceneMoveBusy.current = false;
      setMovingScene(false);
    }
  };

  const updateMovedChapters = async (from: ChapterMeta, to: ChapterMeta, result: Awaited<ReturnType<typeof moveSceneBetweenChapters>>) => {
    const updates = new Map([[from.id, result.from], [to.id, result.to]]);
    const apply = (chapter: ChapterMeta) => {
      const update = updates.get(chapter.id);
      return update && chapter.version <= update.version ? { ...chapter, ...update } : chapter;
    };
    setDetail((current) => current ? { ...current, chapters: current.chapters.map(apply) } : current);
    setLive((current) => ({ ...current, [from.id]: result.from.word_count, [to.id]: result.to.word_count }));
    const cached = await cache.project(projectId);
    if (cached) await cache.setProject({ ...cached, chapters: cached.chapters.map(apply) });
  };

  const moveAcrossChapters = async (scene: SceneMeta, chapterId: string, beforePassageIndex: number | null) => {
    const from = chapters.find((chapter) => chapter.id === scene.chapter_id);
    const to = chapters.find((chapter) => chapter.id === chapterId);
    if (sceneMoveBusy.current || offline || !from || !to) return;
    sceneMoveBusy.current = true;
    setMovingScene(true);
    setSceneMove(null);
    try {
      const result = await moveSceneBetweenChapters(scene.id, from, to, beforePassageIndex);
      setSceneMove({ kind: "across", from, to, sceneId: scene.id, passageIndex: result.from_passage_index, sourceVersion: result.from.version, title: scene.title });
      await updateMovedChapters(from, to, result);
      await reloadScenes();
    } catch (e) {
      alert(e instanceof SceneMoveError ? e.message : describeError(e));
      reload();
      await reloadScenes().catch((error) => setScenesError(describeError(error)));
    } finally {
      sceneMoveBusy.current = false;
      setMovingScene(false);
    }
  };

  /** Take away the last move's Undo, once its chapters have changed under it. */
  const forgetSceneMove = () => setSceneMove(null);

  const undoSceneMove = async () => {
    if (!sceneMove || sceneMoveBusy.current || offline) return;
    sceneMoveBusy.current = true;
    setMovingScene(true);
    try {
      if (sceneMove.kind === "across") {
        const result = await moveSceneBetweenChapters(sceneMove.sceneId, sceneMove.to, sceneMove.from, sceneMove.passageIndex, {
          projectId, destinationVersion: sceneMove.sourceVersion,
        });
        await updateMovedChapters(sceneMove.to, sceneMove.from, result);
      } else {
        const result = await arrangeChapterScenes(sceneMove.chapter, sceneMove.sceneIds, { projectId, sceneIds: sceneMove.expectedIds });
        onSaved(sceneMove.chapter.id, result);
        setLive((current) => ({ ...current, [sceneMove.chapter.id]: result.word_count }));
        const cached = await cache.project(projectId);
        if (cached) await cache.setProject({ ...cached, chapters: cached.chapters.map((c) => c.id === sceneMove.chapter.id ? { ...c, ...result } : c) });
      }
      setSceneMove(null);
      await reloadScenes();
    } catch (e) {
      alert(e instanceof SceneMoveError ? e.message : describeError(e));
      reload();
      await reloadScenes().catch((error) => setScenesError(describeError(error)));
    } finally {
      sceneMoveBusy.current = false;
      setMovingScene(false);
    }
  };

  return {
    selectedScene, setSelectedScene, sceneMove, movingScene,
    addScene, updateScene, addThread, editThread, reorderThreads, deleteThread, addPayoff, editPayoff, deletePayoff, deleteScene, reorderScenes, moveAcrossChapters, forgetSceneMove, undoSceneMove,
  };
}

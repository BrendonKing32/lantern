import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { api, ApiError, describeError } from "../api";
import { loadScenes, loadThreads } from "../sync";
import { cache } from "../local";
import { deleteConfirm, ownerAttachments, type AttachmentOwner } from "../attachments";
import { arrangeChapterScenes, moveSceneBetweenChapters, SceneMoveError } from "../sceneArrangement";
import type { Attachment, ChapterMeta, PlotThread, ProjectDetail, SaveResult, SceneMeta, ScenePlaceholder } from "../../shared/types";
import { withoutThread } from "../../shared/plotThreads";
import type { View } from "./views";

/**
 * The novel's scene listing, shared by Scenes, Timeline, the Corkboard, To-do and the Story Guide.
 * The novel view calls this once and passes it to each of them, so there is only ever one copy.
 */
export function useSceneListing(projectId: string, view: View) {
  const [scenes, setScenes] = useState<SceneMeta[] | null>(null);
  const [placeholders, setPlaceholders] = useState<ScenePlaceholder[]>([]);
  /** The novel's plot threads; null until they load, or when they can't be had. */
  const [threads, setThreads] = useState<PlotThread[] | null>(null);
  /** The threads can't be had: not from the server, and there's no copy on this device. */
  const [threadsFailed, setThreadsFailed] = useState(false);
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
    // Cards show without their threads' names if these don't load.
    setThreadsFailed(false);
    loadThreads(projectId).then(({ data }) => { if (active) setThreads(data); })
      .catch(() => { if (active) { setThreads(null); setThreadsFailed(true); } });
    return () => { active = false; };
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

  /** Show and keep the server's thread list, or the one here with the change made if that can't be read. */
  const threadsChanged = async (change: (list: PlotThread[]) => PlotThread[]) => {
    const list = await api.threads(projectId).catch(() => change(threads ?? []));
    void cache.setThreads(projectId, list);
    setThreads(list);
  };
  const threadAdded = (thread: PlotThread) => threadsChanged((list) => [...list, thread]);

  /** Take a deleted thread off the list, and its tags off the cards on screen and in this device's copy. */
  const threadDeleted = async (id: string) => {
    setScenes((list) => list && withoutThread(list, id));
    const kept = await cache.scenes(projectId);
    if (kept) await cache.setScenes(projectId, { ...kept, scenes: withoutThread(kept.scenes, id) });
    await threadsChanged((list) => list.filter((thread) => thread.id !== id));
  };

  const reloadScenes = async () => {
    const listing = await api.scenes(projectId);
    void cache.setScenes(projectId, listing);
    setScenes(listing.scenes);
    setPlaceholders(listing.placeholders);
  };

  return { scenes, setScenes, placeholders, threads, setThreads, threadsFailed, threadsChanged, threadAdded, threadDeleted, scenesError, setScenesError, scenesOffline, reloadScenes };
}

export type SceneListing = ReturnType<typeof useSceneListing>;

export type SceneMove =
  | { kind: "arrange"; chapter: ChapterMeta; sceneIds: string[]; expectedIds: string[]; title: string }
  | { kind: "across"; from: ChapterMeta; to: ChapterMeta; sceneId: string; passageIndex: number; sourceVersion: number; title: string };

export type ScenePatch = Partial<Pick<SceneMeta, "title" | "summary" | "pov" | "location" | "characters" | "status" | "chapter_id" | "story_time" | "story_duration" | "threads">> & {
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
  const { scenes, setScenes, setThreads, setScenesError, reloadScenes, threadsChanged, threadAdded, threadDeleted } = listing;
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

  /** Change the thread list on the server, then here. If it had changed elsewhere, show it as it is now and say so. */
  const changeThreads = async (request: Promise<unknown>, change: (list: PlotThread[]) => PlotThread[]) => {
    try {
      await request;
    } catch (e) {
      const outOfDate = e instanceof ApiError && (e.status === 404 || e.status === 409) && e.data?.code !== "name_taken";
      if (!outOfDate) throw e;
      await threadsChanged((list) => list);
      throw new ApiError(e.status, "The threads were changed somewhere else, so this change wasn't made. Check the list and try again.", e.data);
    }
    await threadsChanged(change);
  };

  /** Rename a thread or change its note. `onSaved` runs once the server has the change, before the list reloads. */
  const editThread = (id: string, patch: { name?: string; note?: string }, onSaved?: () => void) => {
    const change = (list: PlotThread[]) => list.map((thread) => thread.id === id ? { ...thread, ...patch } : thread);
    return changeThreads(api.updateThread(id, patch).then(() => {
      setThreads((list) => list && change(list));
      onSaved?.();
    }), change);
  };

  /** `ids` is every thread, in its new order. */
  const reorderThreads = (ids: string[]) =>
    changeThreads(api.reorderThreads(projectId, ids), (list) => ids.flatMap((id) => list.find((thread) => thread.id === id) ?? []));

  const deleteThread = async (id: string) => {
    try {
      await api.deleteThread(id);
    } catch (e) {
      // Already deleted somewhere else: take it off here too.
      if (!(e instanceof ApiError && e.status === 404)) throw e;
    }
    await threadDeleted(id);
  };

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
    addScene, updateScene, addThread, editThread, reorderThreads, deleteThread, deleteScene, reorderScenes, moveAcrossChapters, forgetSceneMove, undoSceneMove,
  };
}

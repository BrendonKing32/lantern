import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api";
import type { LabelSnapshot } from "../sceneLabels";
import type { SceneMeta } from "../../shared/types";
import { sceneParser } from "../sceneParser";
import type { EditorControls } from "./ChapterEditor";
import type { View } from "./views";

/** The card a scene label opens. A label can only open a card of the open chapter, so it comes from the label snapshot. */
export function peekScene(snapshot: LabelSnapshot | null, chapterId: string | undefined, sceneId: string): SceneMeta | undefined {
  if (!snapshot || snapshot.chapterId !== chapterId) return undefined;
  return snapshot.scenes.find((scene) => scene.id === sceneId);
}

export function useLabelSnapshot(
  projectId: string,
  view: View,
  chapterId: string | undefined,
  title: string | undefined,
  controls: { current: EditorControls | null },
) {
  const [snapshot, setSnapshot] = useState<LabelSnapshot | null>(null);
  const [refresh, setRefresh] = useState(0);
  const lastRefresh = useRef(0);
  const lastRequest = useRef<{ projectId: string; chapterId: string; refresh: number } | null>(null);
  const visitedScenes = useRef(false);

  useEffect(() => {
    if (view === "scenes") visitedScenes.current = true;
    if (view !== "write" || !chapterId) return;
    const returningFromScenes = visitedScenes.current;
    visitedScenes.current = false;
    const previous = lastRequest.current;
    if (!returningFromScenes && previous?.projectId === projectId && previous.chapterId === chapterId && previous.refresh === refresh) return;
    const request = { projectId, chapterId, refresh };
    lastRequest.current = request;
    lastRefresh.current = Date.now();
    let active = true;
    let finished = false;
    let retryTimer: number | undefined;
    // One request returns the text and version the cards were matched against, so they always agree.
    const loadLabels = async () => {
      const labels = await api.sceneLabels(chapterId);
      if (!active || labels.chapter.id !== chapterId) return false;
      const { title, version } = labels.chapter;
      setSnapshot({ chapterId, title, version, baseline: labels.text, scenes: labels.scenes });
      return true;
    };
    void loadLabels().catch(() => false).then((success) => {
      finished = true;
      if (active && !success) retryTimer = window.setTimeout(() => setRefresh((n) => n + 1), 30_000);
    });
    return () => {
      active = false;
      window.clearTimeout(retryTimer);
      if (!finished && lastRequest.current === request) lastRequest.current = null;
    };
  }, [projectId, view, chapterId, refresh]);

  useEffect(() => {
    if (view !== "write" || !chapterId || snapshot?.chapterId !== chapterId) return;
    // Counted once the scene parser has loaded (src/sceneParser.ts): at once if it has.
    let baselineCount = sceneParser()?.countScenePassages(snapshot.baseline);
    let lastText: string | undefined;
    let passageCount = baselineCount;
    const timer = window.setInterval(() => {
      const text = controls.current?.text();
      if (text === undefined || Date.now() - lastRefresh.current < 30_000) return;
      const parser = sceneParser();
      if (!parser) return;
      baselineCount ??= parser.countScenePassages(snapshot.baseline);
      if (text !== lastText) {
        lastText = text;
        passageCount = parser.countScenePassages(text);
      }
      if (passageCount !== baselineCount) {
        setRefresh((n) => n + 1);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [view, chapterId, title, snapshot, controls]);

  // Labels are matched with the title the baseline was read with; a rename refreshes them once.
  useEffect(() => {
    if (view !== "write" || !snapshot || snapshot.chapterId !== chapterId || title === undefined) return;
    if (title !== snapshot.title) setRefresh((n) => n + 1);
  }, [view, chapterId, title, snapshot]);

  const chapterSaved = useCallback((id: string, replaced?: boolean) => {
    if (replaced && id === chapterId) setRefresh((n) => n + 1);
  }, [chapterId]);
  return { snapshot, chapterSaved };
}

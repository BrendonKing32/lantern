import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api";
import { peekScene, useLabelSnapshot } from "./ProjectView";
import type { EditorControls } from "./ChapterEditor";
import type { SceneMeta } from "../../shared/types";
import { countScenePassages } from "../../shared/scenes";

vi.mock("../../shared/scenes", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../shared/scenes")>();
  return { ...actual, countScenePassages: vi.fn(actual.countScenePassages) };
});

const hooks = vi.hoisted(() => ({
  slots: [] as any[],
  index: 0,
  effects: [] as (() => void)[],
  dirty: false,
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useState(initial: unknown) {
      const index = hooks.index++;
      if (!(index in hooks.slots)) hooks.slots[index] = typeof initial === "function" ? (initial as () => unknown)() : initial;
      return [hooks.slots[index], (value: any) => {
        hooks.slots[index] = typeof value === "function" ? value(hooks.slots[index]) : value;
        hooks.dirty = true;
      }];
    },
    useRef(initial: unknown) {
      const index = hooks.index++;
      return hooks.slots[index] ??= { current: initial };
    },
    useEffect(effect: () => void | (() => void), deps: unknown[]) {
      const index = hooks.index++;
      const previous = hooks.slots[index];
      if (previous && deps.every((dep, i) => Object.is(dep, previous.deps[i]))) return;
      hooks.effects.push(() => {
        previous?.cleanup?.();
        hooks.slots[index] = { deps, cleanup: effect() };
      });
    },
    useCallback(callback: unknown) {
      hooks.index++;
      return callback;
    },
  };
});

describe("label snapshot refresh", () => {
  let text: string;
  let chapter: { id: string; version: number; content: string; word_count: number; updated_at: string };
  let view: "write" | "scenes" | "board";
  let controls: { current: EditorControls };
  let result: ReturnType<typeof useLabelSnapshot>;
  let cards: SceneMeta[];
  let title: string;

  const render = () => {
    hooks.index = 0;
    hooks.dirty = false;
    result = useLabelSnapshot("p", view, chapter.id, title, controls);
    for (const effect of hooks.effects.splice(0)) effect();
  };
  const settle = async () => {
    for (let i = 0; i < 12; i++) {
      await Promise.resolve();
      if (hooks.dirty) render();
    }
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(countScenePassages).mockClear();
    vi.stubGlobal("window", globalThis);
    hooks.slots = [];
    hooks.effects = [];
    hooks.dirty = false;
    text = "First passage.";
    chapter = { id: "c", version: 1, content: text, word_count: 2, updated_at: "" };
    view = "write";
    controls = { current: { text: () => text, reveal: () => false, revealScene: () => false, place: () => null, returnTo: () => false } };
    cards = [];
    title = "Chapter";
    vi.spyOn(api, "sceneLabels").mockImplementation(async (id) => ({
      chapter: { id, title, version: chapter.version }, text: chapter.content, scenes: cards, placeholders: [],
    }));
    vi.spyOn(api, "getChapter");
    vi.spyOn(api, "scenes");
  });

  afterEach(() => {
    for (const slot of hooks.slots) slot?.cleanup?.();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("does not ask for scene labels again for ten routine saves", async () => {
    render();
    await settle();
    for (let i = 0; i < 10; i++) {
      chapter.version++;
      chapter.content = text = `First passage, save ${i}.`;
      result.chapterSaved(chapter.id);
      render();
      await settle();
    }
    expect(api.sceneLabels).toHaveBeenCalledTimes(1);
    expect(result.snapshot?.baseline).toBe("First passage.");
  });

  it("refreshes for a replacement, a new chapter, and returning from Scenes", async () => {
    render();
    await settle();
    result.chapterSaved(chapter.id, true);
    render();
    await settle();
    expect(api.sceneLabels).toHaveBeenCalledTimes(2);
    view = "board";
    render();
    view = "write";
    render();
    await settle();
    expect(api.sceneLabels).toHaveBeenCalledTimes(2);
    view = "scenes";
    render();
    view = "board";
    render();
    view = "write";
    render();
    await settle();
    expect(api.sceneLabels).toHaveBeenCalledTimes(3);
    chapter.id = "other";
    render();
    await settle();
    expect(api.sceneLabels).toHaveBeenCalledTimes(4);
    expect(result.snapshot?.chapterId).toBe("other");
  });

  it("refreshes moved scene labels and text on returning to Write", async () => {
    const scene = { id: "moving", chapter_id: "c", in_text: true } as SceneMeta;
    cards = [scene];
    render();
    await settle();
    view = "scenes";
    render();
    chapter.content = text = "First passage.\n\n***\n\nMoving passage.";
    chapter.version++;
    const moved = { ...scene, passage_index: 1 };
    cards = [moved];
    view = "write";
    render();
    await settle();
    expect(api.sceneLabels).toHaveBeenCalledTimes(2);
    expect(result.snapshot).toMatchObject({ baseline: text, scenes: [moved] });
  });

  it("keeps labels on failure and throttles passage-count refreshes", async () => {
    render();
    await settle();
    const snapshot = result.snapshot;
    vi.mocked(api.sceneLabels).mockRejectedValueOnce(new Error("offline"));
    result.chapterSaved(chapter.id, true);
    render();
    await settle();
    expect(result.snapshot).toBe(snapshot);
    text = "First passage.\n\n***\n\nSecond passage.";
    await vi.advanceTimersByTimeAsync(29_000);
    await settle();
    expect(api.sceneLabels).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1_000);
    await settle();
    expect(api.sceneLabels).toHaveBeenCalledTimes(3);
    expect(result.snapshot).not.toBe(snapshot);
  });

  it("counts only changed text after the throttle and refreshes on the next tick for a new break", async () => {
    render();
    await settle();
    expect(vi.mocked(countScenePassages).mock.calls).toEqual([["First passage."]]);

    text = "Edited passage.";
    await vi.advanceTimersByTimeAsync(29_000);
    await settle();
    expect(countScenePassages).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    await settle();
    expect(vi.mocked(countScenePassages).mock.calls[1]).toEqual([text]);
    await vi.advanceTimersByTimeAsync(3_000);
    await settle();
    expect(countScenePassages).toHaveBeenCalledTimes(2);
    expect(api.sceneLabels).toHaveBeenCalledTimes(1);

    text = "Edited passage.\n\n```\n***\n```";
    await vi.advanceTimersByTimeAsync(1_000);
    await settle();
    expect(countScenePassages).toHaveBeenCalledTimes(3);
    expect(api.sceneLabels).toHaveBeenCalledTimes(1);

    text += "\n\n***\n\nSecond passage.";
    await vi.advanceTimersByTimeAsync(999);
    await settle();
    expect(api.sceneLabels).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(api.sceneLabels).toHaveBeenCalledTimes(2);
  });

  it("retries a failed initial load without waiting for a passage change", async () => {
    vi.mocked(api.sceneLabels).mockRejectedValueOnce(new Error("offline"));
    render();
    await settle();
    expect(result.snapshot).toBeNull();
    await vi.advanceTimersByTimeAsync(30_000);
    await settle();
    expect(api.sceneLabels).toHaveBeenCalledTimes(2);
    expect(result.snapshot?.chapterId).toBe("c");
  });

  it("asks only for the new chapter's labels when switching, never the novel's scene list", async () => {
    render();
    await settle();
    chapter.id = "other";
    chapter.version = 7;
    chapter.content = text = "Another chapter.";
    render();
    await settle();
    expect(vi.mocked(api.sceneLabels).mock.calls.map(([id]) => id)).toEqual(["c", "other"]);
    expect(api.scenes).not.toHaveBeenCalled();
    expect(api.getChapter).not.toHaveBeenCalled();
    expect(result.snapshot).toEqual({ chapterId: "other", title: "Chapter", version: 7, baseline: "Another chapter.", scenes: [] });
  });

  it("refreshes once when the chapter is renamed", async () => {
    render();
    await settle();
    title = "Renamed";
    render();
    await settle();
    render();
    await settle();
    expect(api.sceneLabels).toHaveBeenCalledTimes(2);
    expect(result.snapshot?.title).toBe("Renamed");
  });

  it("refreshes once on returning from Scenes", async () => {
    render();
    await settle();
    view = "scenes";
    render();
    view = "write";
    render();
    await settle();
    render();
    await settle();
    expect(api.sceneLabels).toHaveBeenCalledTimes(2);
  });
});

describe("scene peek", () => {
  const card = { id: "s1", chapter_id: "c", title: "The storm" } as SceneMeta;
  const snapshot = { chapterId: "c", title: "Chapter", version: 3, baseline: "", scenes: [card] };

  it("opens a card from the open chapter's label snapshot", () => {
    expect(peekScene(snapshot, "c", "s1")).toBe(card);
    expect(peekScene(snapshot, "c", "missing")).toBeUndefined();
  });

  it("opens nothing from another chapter's snapshot or before labels load", () => {
    expect(peekScene(snapshot, "other", "s1")).toBeUndefined();
    expect(peekScene(null, "c", "s1")).toBeUndefined();
  });
});

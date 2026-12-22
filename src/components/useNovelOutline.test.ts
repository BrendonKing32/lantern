import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError } from "../api";
import { cache } from "../local";
import { navigate } from "../router";
import { useNovelOutline } from "./useNovelOutline";
import type { Act, ChapterMeta, DeletedChapter, ProjectDetail } from "../../shared/types";

vi.mock("../router", async (importOriginal) => ({ ...(await importOriginal<typeof import("../router")>()), navigate: vi.fn() }));

const hooks = vi.hoisted(() => ({ slots: [] as any[], index: 0, effects: [] as (() => void)[] }));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const same = (deps: unknown[], previous?: unknown[]) => previous !== undefined && deps.every((dep, i) => Object.is(dep, previous[i]));
  return {
    ...actual,
    useState(initial: unknown) {
      const index = hooks.index++;
      if (!(index in hooks.slots)) hooks.slots[index] = initial;
      return [hooks.slots[index], (value: any) => {
        hooks.slots[index] = typeof value === "function" ? value(hooks.slots[index]) : value;
      }];
    },
    useRef(initial: unknown) {
      return hooks.slots[hooks.index++] ??= { current: initial };
    },
    useEffect(effect: () => void, deps: unknown[]) {
      const index = hooks.index++;
      if (same(deps, hooks.slots[index])) return;
      hooks.slots[index] = deps;
      hooks.effects.push(effect);
    },
    useCallback(callback: unknown, deps: unknown[]) {
      const index = hooks.index++;
      if (!same(deps, hooks.slots[index]?.deps)) hooks.slots[index] = { callback, deps };
      return hooks.slots[index].callback;
    },
  };
});

const chapter = (id: string, position: number, more: Partial<ChapterMeta> = {}): ChapterMeta => ({
  id, project_id: "p", title: `Title ${id}`, synopsis: "", revision_status: "drafting", position,
  word_count: 10, version: 1, updated_at: "2026-01-01", act_id: null, ...more,
});
const act = (id: string, position: number): Act => ({ id, project_id: "p", title: `Act ${id}`, position });
const deleted: DeletedChapter = { id: "gone", title: "Gone", word_count: 7, deleted_at: "2026-01-01" };

describe("chapter and act changes", () => {
  let detail: ProjectDetail | null;
  let selectedId: string | undefined;
  let words: Record<string, number>;
  let outline: ReturnType<typeof useNovelOutline>;
  const load = vi.fn();
  const select = vi.fn();
  const told = vi.fn();
  const asked = vi.fn();

  const setDetail = (next: any) => { detail = typeof next === "function" ? next(detail) : next; };
  const render = () => {
    hooks.index = 0;
    // A new wordsFor each time, as typing makes.
    outline = useNovelOutline({ projectId: "p", detail, setDetail, load, selectedId, wordsFor: (c) => words[c.id] ?? c.word_count, select });
    for (const effect of hooks.effects.splice(0)) effect();
    return outline;
  };
  const ids = () => detail!.chapters.map((c) => c.id);
  const refused = () => Promise.reject(new ApiError(500, "The server said no.", null));
  /** A request that waits to be answered. */
  const held = <T>() => {
    let answer!: (value: T) => void;
    let refuse!: (error: Error) => void;
    const promise = new Promise<T>((resolve, reject) => { answer = resolve; refuse = reject; });
    return { promise, answer, refuse };
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    hooks.slots = [];
    hooks.effects = [];
    detail = {
      project: { id: "p", title: "The harbour", dialect: "american" } as ProjectDetail["project"],
      chapters: [chapter("a", 0, { act_id: "one" }), chapter("b", 1, { act_id: "one" }), chapter("c", 2, { act_id: "two" })],
      acts: [act("one", 0), act("two", 1)],
    };
    selectedId = "a";
    words = {};
    asked.mockReturnValue(true);
    vi.stubGlobal("alert", told);
    vi.stubGlobal("confirm", asked);
    vi.spyOn(api, "deletedChapters").mockResolvedValue([deleted]);
    vi.spyOn(cache, "setProject").mockResolvedValue(undefined as never);
    vi.spyOn(cache, "setChapterStatus").mockResolvedValue(undefined as never);
    render();
    await Promise.resolve();
    render();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe("shown at once, then on failure explained and reloaded", () => {
    it.each<[string, "reorder" | "updateChapter" | "renameAct" | "renameProject" | "setDialect", () => unknown, () => unknown, unknown]>([
      ["arrange", "reorder", () => outline.arrange(["b", "a", "c"], {}), ids, ["b", "a", "c"]],
      ["rename", "updateChapter", () => outline.rename("b", "The pier"), () => detail!.chapters[1].title, "The pier"],
      ["setSynopsis", "updateChapter", () => outline.setSynopsis("b", "They leave."), () => detail!.chapters[1].synopsis, "They leave."],
      ["renameAct", "renameAct", () => outline.renameAct("two", "Landfall"), () => detail!.acts[1].title, "Landfall"],
      ["renameProject", "renameProject", () => outline.renameProject(" The pier "), () => detail!.project.title, "The pier"],
      ["changeDialect", "setDialect", () => outline.changeDialect("british"), () => detail!.project.dialect, "british"],
    ])("%s", async (_name, request, change, shown, expected) => {
      const answer = held<never>();
      const sent = vi.spyOn(api, request).mockReturnValue(answer.promise);
      const done = change();
      expect(sent).toHaveBeenCalledTimes(1);
      expect(shown()).toEqual(expected);
      expect(load).not.toHaveBeenCalled();
      answer.refuse(new ApiError(500, "The server said no.", null));
      await done;
      expect(told.mock.calls).toEqual([["The server said no."]]);
      expect(load).toHaveBeenCalledTimes(1);
    });
  });

  describe("waits for the server, and on failure only says why", () => {
    it.each<[string, "createChapter" | "restoreChapter" | "deleteChapter" | "createAct" | "updateChapter", () => unknown]>([
      ["addChapter", "createChapter", () => outline.addChapter()],
      ["restoreChapter", "restoreChapter", () => outline.restoreChapter(deleted)],
      ["remove", "deleteChapter", () => outline.remove(detail!.chapters[0])],
      ["startAct", "createAct", () => outline.onStartAct("b")],
      ["setChapterStatus", "updateChapter", () => outline.setChapterStatus("b", "done")],
    ])("%s", async (_name, request, change) => {
      const before = detail;
      const answer = held<never>();
      const sent = vi.spyOn(api, request).mockReturnValue(answer.promise);
      void change();
      expect(sent).toHaveBeenCalledTimes(1);
      expect(detail).toBe(before);
      answer.refuse(new ApiError(500, "The server said no.", null));
      await vi.waitFor(() => expect(told.mock.calls).toEqual([["The server said no."]]));
      render();
      expect(detail).toBe(before);
      expect(outline.trash).toEqual([deleted]);
      expect(outline.renamingActId).toBeNull();
      expect(load).not.toHaveBeenCalled();
      expect(select).not.toHaveBeenCalled();
      expect(navigate).not.toHaveBeenCalled();
      expect(cache.setProject).not.toHaveBeenCalled();
      expect(cache.setChapterStatus).not.toHaveBeenCalled();
    });
  });

  it("removeAct waits for the server, and on failure says why and reloads", async () => {
    const before = detail;
    vi.spyOn(api, "deleteAct").mockImplementation(refused);
    const done = outline.removeAct(detail!.acts[0]);
    expect(detail).toBe(before);
    await done;
    expect(detail).toBe(before);
    expect(told.mock.calls).toEqual([["The server said no."]]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("takes only order and acts from the server, keeping this page's version of each chapter", async () => {
    const answer = held<{ acts: Act[]; chapters: ChapterMeta[] }>();
    vi.spyOn(api, "deleteAct").mockReturnValue(answer.promise);
    const done = outline.removeAct(detail!.acts[0]);
    // Saved while the request was on its way.
    setDetail((d: ProjectDetail) => ({ ...d, chapters: d.chapters.map((c) => (c.id === "a" ? { ...c, word_count: 50, version: 4, title: "Newer" } : c)) }));
    const acts = [act("two", 0)];
    answer.answer({ acts, chapters: [chapter("b", 0), chapter("a", 1, { act_id: "two" }), chapter("new", 2)] });
    await done;
    expect(detail!.acts).toEqual(acts);
    expect(detail!.chapters).toEqual([
      chapter("b", 0),
      chapter("a", 1, { act_id: "two", word_count: 50, version: 4, title: "Newer" }),
      chapter("new", 2),
    ]);
  });

  it("opens a new act for naming until it's named", async () => {
    vi.spyOn(api, "createAct").mockResolvedValue({ acts: [...detail!.acts, act("three", 2)], chapters: detail!.chapters });
    outline.addAct();
    await vi.waitFor(() => expect(render().renamingActId).toBe("three"));
    expect(api.createAct).toHaveBeenCalledWith("p", undefined, null);
    outline.doneRenamingAct();
    expect(render().renamingActId).toBeNull();
  });

  it("gives the first act the whole book", () => {
    detail = { ...detail!, acts: [] };
    vi.spyOn(api, "createAct").mockReturnValue(held<never>().promise);
    render().addAct();
    expect(api.createAct).toHaveBeenCalledWith("p", undefined, "a");
  });

  it("keeps a new status on this device too", async () => {
    vi.spyOn(api, "updateChapter").mockResolvedValue({ revision_status: "done" } as never);
    await outline.setChapterStatus("b", "done");
    expect(detail!.chapters[1].revision_status).toBe("done");
    expect(cache.setChapterStatus).toHaveBeenCalledWith("p", "b", "done");
  });

  it("deletes a chapter here and on this device, and opens the one before it", async () => {
    vi.spyOn(api, "deleteChapter").mockResolvedValue(undefined as never);
    selectedId = "b";
    words = { b: 99 };
    render();
    await outline.remove(detail!.chapters[1]);
    render();
    expect(ids()).toEqual(["a", "c"]);
    expect(cache.setProject).toHaveBeenCalledWith(expect.objectContaining({ chapters: detail!.chapters }));
    expect(navigate).toHaveBeenCalledWith("p", "a", true);
    expect(outline.trash).toEqual([expect.objectContaining({ id: "b", word_count: 99 }), deleted]);
  });

  it("keeps another chapter's save that lands while the delete is on its way", async () => {
    const answer = held<never>();
    vi.spyOn(api, "deleteChapter").mockReturnValue(answer.promise);
    const done = outline.remove(detail!.chapters[1]);
    setDetail((d: ProjectDetail) => ({ ...d, chapters: d.chapters.map((c) => (c.id === "c" ? { ...c, word_count: 50, version: 4 } : c)) }));
    render();
    answer.answer(undefined as never);
    await done;
    expect(detail!.chapters).toEqual([chapter("a", 0, { act_id: "one" }), chapter("c", 2, { act_id: "two", word_count: 50, version: 4 })]);
    // The copy kept for offline has it too.
    expect(cache.setProject).toHaveBeenCalledWith(expect.objectContaining({ chapters: detail!.chapters }));
  });

  it("stays where the writer went while the open chapter was being deleted", async () => {
    const answer = held<never>();
    vi.spyOn(api, "deleteChapter").mockReturnValue(answer.promise);
    const done = outline.remove(detail!.chapters[0]);
    selectedId = "c";
    render();
    answer.answer(undefined as never);
    await done;
    expect(ids()).toEqual(["b", "c"]);
    expect(navigate).not.toHaveBeenCalled();
  });

  it("never deletes the only chapter, or one the writer keeps", async () => {
    vi.spyOn(api, "deleteChapter");
    asked.mockReturnValue(false);
    await outline.remove(detail!.chapters[0]);
    detail = { ...detail!, chapters: [detail!.chapters[0]] };
    render();
    await outline.remove(detail.chapters[0]);
    expect(asked).toHaveBeenCalledTimes(1);
    expect(told.mock.calls).toEqual([["A novel needs at least one chapter."]]);
    expect(api.deleteChapter).not.toHaveBeenCalled();
  });

  it("keeps the rows' callbacks the same while acting on the latest book", async () => {
    const { rename, remove, onStartAct, setChapterStatus } = outline;
    // Another chapter and act arrive, a chapter is saved, and another one is opened.
    detail = {
      ...detail!,
      chapters: [...detail!.chapters.map((c) => ({ ...c, version: 2 })), chapter("d", 3, { act_id: "three" })],
      acts: [...detail!.acts, act("three", 2)],
    };
    selectedId = "d";
    words = { d: 42 };
    render();
    for (const [now, first] of [[outline.rename, rename], [outline.remove, remove], [outline.onStartAct, onStartAct], [outline.setChapterStatus, setChapterStatus]]) {
      expect(now).toBe(first);
    }

    vi.spyOn(api, "createAct").mockResolvedValue({ acts: [...detail.acts, act("four", 3)], chapters: detail.chapters });
    onStartAct("d");
    // Judged against the old acts, the new one would be "three".
    await vi.waitFor(() => expect(render().renamingActId).toBe("four"));

    vi.spyOn(api, "deleteChapter").mockResolvedValue(undefined as never);
    await remove(detail.chapters[3]);
    expect(ids()).toEqual(["a", "b", "c"]);
    expect(detail.chapters.every((c) => c.version === 2)).toBe(true);
    expect(navigate).toHaveBeenCalledWith("p", "c", true);
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChapterMeta, Milestone } from "../shared/types";
import type { EditorControls } from "./components/editorControls";

/** What the server and this device hold, and every request made, in order. */
const world = vi.hoisted(() => ({
  chapters: new Map<string, { title: string; content: string; version: number }>(),
  history: [] as string[],
  drafts: new Map<string, { chapterId: string; content: string; baseVersion: number; savedAt: number }>(),
  calls: [] as string[],
  /** Runs before a save reaches the server; throw to refuse it. */
  beforeSave: undefined as undefined | ((id: string) => void),
}));

vi.mock("./api", () => {
  class ApiError extends Error {
    constructor(public status: number, message: string, public data: unknown = null) { super(message); }
  }
  return {
    ApiError,
    describeError: (e: unknown) => (e instanceof ApiError ? e.message : "Can't reach Lantern."),
    api: {
      createChapter: async (projectId: string, title: string) => {
        const id = `new-${world.chapters.size}`;
        world.calls.push(`create ${title}`);
        world.chapters.set(id, { title, content: "", version: 1 });
        return { id, project_id: projectId, title, version: 1 };
      },
      getChapter: async (id: string) => {
        if (!world.chapters.has(id)) throw new ApiError(404, "Chapter not found");
        return { id, ...world.chapters.get(id)! };
      },
      saveChapter: async (id: string, content: string, base: number, options: { snapshot?: string } = {}) => {
        world.calls.push(`save ${id} v${base}${options.snapshot ? ` ${options.snapshot}` : ""}: ${content}`);
        world.beforeSave?.(id);
        const chapter = world.chapters.get(id)!;
        if (chapter.version !== base) throw new ApiError(409, "This chapter was changed elsewhere.");
        if (options.snapshot === "restore") world.history.push(chapter.content);
        world.chapters.set(id, { ...chapter, content, version: base + 1 });
        return { version: base + 1, word_count: 0, updated_at: "now" };
      },
    },
  };
});
vi.mock("./local", () => ({
  draftToSave: (draft: unknown) => draft,
  drafts: {
    read: async (id: string) => world.drafts.get(id) ?? null,
    acknowledge: async (draft: { chapterId: string }) => void world.drafts.delete(draft.chapterId),
  },
  reopenStorage: async () => {},
}));
vi.mock("./sync", () => ({
  forgetChapter: async (id: string) => void world.calls.push(`forget ${id}`),
  rememberSaved: async () => {},
  openEditors: new Set<string>(),
}));

// The real flushForSceneMove runs, so unsaved writing and versions are checked as the app does.
import { restoreFromMilestone, type ComparedMilestone } from "./milestoneRestore";

const THEN = "Mara walked to the pier.";
const NOW = "Mara ran to the harbour.";
const CHANGED = "This chapter changed while you were comparing. Close and compare again.";
const chapter = { id: "a", title: "The return", version: 1 } as ChapterMeta;
const milestone = { id: "m", name: "First draft" } as Milestone;

let controls: EditorControls | null;
let added: Map<string, ChapterMeta>;
const load = vi.fn(() => void world.calls.push("load"));

const run = (restored: Partial<Parameters<typeof restoreFromMilestone>[1]> = {}, activeText: ComparedMilestone["activeText"] = null) =>
  restoreFromMilestone(
    { projectId: "p", comparison: { milestone, activeText }, editorControls: { current: controls }, addedMilestoneChapters: added, load },
    { chapter, oldId: "a", title: "The return", text: THEN, expected: NOW, ...restored },
  );
/** Restore a chapter deleted since the milestone. */
const addBack = () => run({ chapter: undefined, oldId: "gone", expected: "" });

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("navigator", { onLine: true });
  world.chapters = new Map([["a", { title: "The return", content: NOW, version: 4 }]]);
  world.history = [];
  world.drafts = new Map();
  world.calls = [];
  world.beforeSave = undefined;
  controls = null;
  added = new Map();
});

describe("restoring a chapter from a milestone", () => {
  it("refuses offline, before any request", async () => {
    vi.stubGlobal("navigator", { onLine: false });
    await expect(run()).rejects.toThrow("Restoring a chapter needs a connection. Reconnect and try again.");
    await expect(addBack()).rejects.toThrow("needs a connection");
    expect(world.calls).toEqual([]);
    expect(added.size).toBe(0);
  });

  describe("the open chapter", () => {
    const active = { id: "a", text: NOW };
    let steps: string[];
    let onScreen: string;
    beforeEach(() => {
      steps = [];
      onScreen = NOW;
      controls = {
        text: () => { steps.push("compare"); return onScreen; },
        saveForMilestone: async () => void steps.push("save"),
        restore: async (content: string) => { steps.push("restore"); onScreen = content; },
      } as EditorControls;
    });

    it("saves, compares again, then restores through the editor", async () => {
      await run({}, active);
      expect(steps).toEqual(["save", "compare", "restore", "save"]);
      expect(onScreen).toBe(THEN);
      expect(world.calls).toEqual([]);
    });

    it("refuses if it changed while comparing", async () => {
      onScreen = `${NOW} And back.`;
      await expect(run({}, active)).rejects.toThrow(CHANGED);
      expect(steps).toEqual(["save", "compare"]);
    });

    it("refuses with the editor's own message when its writing can't be saved", async () => {
      controls!.saveForMilestone = async () => { throw new Error("Open this chapter and resolve its save before trying again."); };
      await expect(run({}, active)).rejects.toThrow("Open this chapter and resolve its save before trying again.");
      expect(steps).toEqual([]);
    });

    it("refuses if the editor is gone", async () => {
      controls = null;
      await expect(run({}, active)).rejects.toThrow("Open this chapter and save it first.");
      expect(world.calls).toEqual([]);
    });
  });

  describe("a chapter that isn't open", () => {
    it("saves against the version just read, keeps the old text in History and forgets the kept copy", async () => {
      await run();
      expect(world.calls).toEqual(["forget a", `save a v4 restore: ${THEN}`, "forget a", "load"]);
      expect(world.history).toEqual([NOW]);
      expect(world.chapters.get("a")).toMatchObject({ content: THEN, version: 5 });
    });

    it("sends unsaved writing first, so History keeps that too", async () => {
      const unsaved = `${NOW} The boats were gone.`;
      world.drafts.set("a", { chapterId: "a", content: unsaved, baseVersion: 4, savedAt: 1 });
      await run({ expected: unsaved });
      expect(world.calls).toEqual([`save a v4: ${unsaved}`, "forget a", `save a v5 restore: ${THEN}`, "forget a", "load"]);
      expect(world.history).toEqual([unsaved]);
    });

    it("refuses if it changed while comparing, and fetches the novel again", async () => {
      world.chapters.set("a", { title: "The return", content: "From the desk.", version: 5 });
      await expect(run()).rejects.toThrow(CHANGED);
      expect(world.calls).toEqual(["forget a", "load"]);
      expect(world.chapters.get("a")!.content).toBe("From the desk.");
    });

    it("overwrites nothing if it changes between the check and the save", async () => {
      world.beforeSave = (id) => void world.chapters.set(id, { title: "The return", content: "From the desk.", version: 5 });
      await expect(run()).rejects.toThrow("This chapter was changed elsewhere.");
      expect(world.chapters.get("a")).toMatchObject({ content: "From the desk.", version: 5 });
      expect(world.calls.slice(-2)).toEqual(["forget a", "load"]);
    });

    it("can be tried again after the save fails", async () => {
      world.beforeSave = () => { throw new Error("The connection dropped."); };
      await expect(run()).rejects.toThrow("The connection dropped.");
      expect(world.chapters.get("a")!.content).toBe(NOW);
      world.beforeSave = undefined;
      await run();
      expect(world.history).toEqual([NOW]);
      expect(world.chapters.get("a")!.content).toBe(THEN);
    });
  });

  describe("a chapter deleted since", () => {
    it("is created, then filled", async () => {
      await addBack();
      expect(world.calls).toEqual(["create The return", "forget new-1", `save new-1 v1 restore: ${THEN}`, "forget new-1", "load"]);
      expect(world.chapters.get("new-1")!.content).toBe(THEN);
      expect(added.size).toBe(0);
    });

    it("isn't remembered if it couldn't be created", async () => {
      const { api } = await import("./api");
      const create = vi.spyOn(api, "createChapter").mockRejectedValueOnce(new Error("The connection dropped."));
      await expect(addBack()).rejects.toThrow("The connection dropped.");
      create.mockRestore();
      expect(added.size).toBe(0);
      expect(world.calls).toEqual([]);
    });

    it("fills the same chapter on a second try after the save fails", async () => {
      world.beforeSave = () => { throw new Error("The connection dropped."); };
      await expect(addBack()).rejects.toThrow(
        "The new chapter “The return” was created but couldn't be filled. Try again or open it in your novel. The connection dropped.");
      expect(world.calls.slice(-2)).toEqual(["forget new-1", "load"]);
      expect([...added.keys()]).toEqual(["m:gone"]);

      world.beforeSave = undefined;
      await addBack();
      expect(world.calls.filter((call) => call.startsWith("create"))).toHaveLength(1);
      expect([...world.chapters.keys()]).toEqual(["a", "new-1"]);
      expect(world.chapters.get("new-1")!.content).toBe(THEN);
      expect(added.size).toBe(0);
    });

    it("counts as done on a second try if the first save arrived but its answer didn't", async () => {
      world.beforeSave = (id) => {
        world.chapters.set(id, { title: "The return", content: THEN, version: 2 });
        throw new Error("The connection dropped.");
      };
      await expect(addBack()).rejects.toThrow("couldn't be filled");
      const before = world.calls.length;
      await addBack();
      expect(world.calls.slice(before)).toEqual(["forget new-1", "load"]);
      expect(added.size).toBe(0);
    });

    it("is created again on a second try if the writer deleted the empty one", async () => {
      world.beforeSave = () => { throw new Error("The connection dropped."); };
      await expect(addBack()).rejects.toThrow("couldn't be filled");
      world.beforeSave = undefined;
      world.chapters.delete("new-1");
      world.chapters.set("b", { title: "The pier", content: "", version: 1 });
      await addBack();
      expect(world.calls.filter((call) => call.startsWith("create"))).toHaveLength(2);
      expect(world.chapters.get("new-2")!.content).toBe(THEN);
      expect(added.size).toBe(0);
    });

    it("isn't created twice when the second try can't reach the server", async () => {
      world.beforeSave = () => { throw new Error("The connection dropped."); };
      await expect(addBack()).rejects.toThrow("couldn't be filled");
      const { api } = await import("./api");
      const read = vi.spyOn(api, "getChapter").mockRejectedValue(new Error("The connection dropped."));
      await expect(addBack()).rejects.toThrow("couldn't be filled");
      read.mockRestore();
      expect(world.calls.filter((call) => call.startsWith("create"))).toHaveLength(1);
      expect([...added.keys()]).toEqual(["m:gone"]);
    });

    it("leaves writing added to the new chapter before a second try", async () => {
      world.beforeSave = () => { throw new Error("The connection dropped."); };
      await expect(addBack()).rejects.toThrow("couldn't be filled");
      world.beforeSave = undefined;
      world.chapters.set("new-1", { title: "The return", content: "Started over.", version: 2 });
      await expect(addBack()).rejects.toThrow("The new chapter “The return” has changed. Open it before trying again.");
      expect(world.chapters.get("new-1")!.content).toBe("Started over.");
    });
  });
});

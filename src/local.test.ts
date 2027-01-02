import { forceCloseDatabase, IDBFactory, IDBIndex, IDBKeyRange, IDBObjectStore } from "fake-indexeddb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SceneListing } from "../shared/types";

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal("localStorage", {
    length: 0,
    key: () => null,
    getItem: () => null,
    removeItem: () => undefined,
  });
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
});

describe("draft storage", () => {
  it("does not let late old chapter writes replace or resurrect invalidated text", async () => {
    const { chapters } = await import("./local");
    const old = {
      id: "c", project_id: "p", title: "First", synopsis: "", position: 0,
      word_count: 1, version: 1, updated_at: "", act_id: null, content: "old", revision_status: "drafting" as const,
    };
    await chapters.write(old);
    await chapters.invalidate("c");
    await chapters.write(old);
    expect(await chapters.read("c")).toBeNull();
    await chapters.restore({ ...old, version: 2, content: "moved" });
    await chapters.write(old);
    expect(await chapters.read("c")).toMatchObject({ version: 2, content: "moved" });
  });
  it("round-trips an unsaved draft", async () => {
    const { drafts } = await import("./local");

    await drafts.write("chapter-1", "A new scene.", 7);

    await expect(drafts.read("chapter-1")).resolves.toMatchObject({
      chapterId: "chapter-1",
      content: "A new scene.",
      baseVersion: 7,
    });

  });

  it("acknowledges only the sent revisions even when later edits return to the sent text", async () => {
    const { drafts } = await import("./local");
    await drafts.write("c", "same", 1, 4);
    const sent = (await drafts.read("c"))!;
    await drafts.write("c", "same", 1, 9);
    await drafts.acknowledge(sent, 2);
    expect(await drafts.read("c")).toMatchObject({ content: "same", baseVersion: 2, revised: 5 });
    const next = (await drafts.read("c"))!;
    await drafts.acknowledge(next, 3);
    expect(await drafts.read("c")).toBeNull();
  });

  it("does not credit discarded conflict revisions after a conflict draft is reset", async () => {
    const { drafts } = await import("./local");
    await drafts.write("c", "mine", 1, 10);
    await drafts.write("c", "mine", 2, 0, "conflict");
    const sent = (await drafts.read("c"))!;
    await drafts.write("c", "mine again", 2, 3, "conflict");
    await drafts.acknowledge(sent, 3);
    expect(await drafts.read("c")).toMatchObject({ content: "mine again", baseVersion: 3, revised: 3, snapshot: undefined });
  });

  it("does not acknowledge an older save over a restored draft at the same base version", async () => {
    const { drafts } = await import("./local");
    await drafts.write("c", "old", 2, 10, undefined, "tab", undefined, "before");
    const sent = (await drafts.read("c"))!;
    await drafts.write("c", "restored", 2, 0, "restore", "tab", "restored", "after");
    await drafts.acknowledge(sent, 3);
    expect(await drafts.read("c")).toMatchObject({ content: "restored", baseVersion: 2, revised: 0, snapshot: "restore" });
  });

  it("does not rebase or delete a different editor's draft", async () => {
    const { drafts } = await import("./local");
    await drafts.write("c", "one tab", 1, 3, undefined, "tab-one");
    const sent = (await drafts.read("c"))!;
    expect(await drafts.adopt(sent, "tab-two")).toBe(true);
    await drafts.write("c", "other tab", 1, 6, undefined, "tab-two");
    await drafts.acknowledge(sent, 2);
    await drafts.clearOwned("c", "tab-one");
    expect(await drafts.read("c")).toMatchObject({ content: "other tab", baseVersion: 1, revised: 6, generation: "tab-two" });
    await expect(drafts.write("c", "late tab one", 2, 4, undefined, "tab-one")).rejects.toThrow("another tab");
    expect(await drafts.read("c")).toMatchObject({ content: "other tab", baseVersion: 1, revised: 6, generation: "tab-two" });
  });

  it("claims a recovered draft without changing its pending work, and rejects stale claims", async () => {
    const { drafts } = await import("./local");
    await drafts.write("c", "saved draft", 1, 8, "restore", "old", "restored");
    const recovered = (await drafts.read("c"))!;
    expect(await drafts.adopt(recovered, "new-tab")).toBe(true);
    expect(await drafts.read("c")).toMatchObject({ content: "saved draft", baseVersion: 1, revised: 8, snapshot: "restore", replacementBase: "restored", generation: "new-tab" });
    expect(await drafts.adopt(recovered, "other-tab")).toBe(false);
    await drafts.acknowledge(recovered, 2);
    expect(await drafts.read("c")).toMatchObject({ baseVersion: 1, revised: 8, generation: "new-tab" });
  });

  it("saves an offline restore before crediting later author edits", async () => {
    const { drafts } = await import("./local");
    const { syncDrafts } = await import("./sync");
    const fetcher = vi.fn()
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValueOnce(new Response(JSON.stringify({ version: 3, word_count: 1, updated_at: "now" })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ version: 4, word_count: 2, updated_at: "now" })));
    vi.stubGlobal("fetch", fetcher);
    await drafts.write("c", "restored plus author", 2, 2, "restore", "tab-one", "restored");
    expect(await syncDrafts()).toBe("offline");
    expect(await drafts.read("c")).toMatchObject({ revised: 2, snapshot: "restore" });
    expect(await syncDrafts()).toBe("done");
    expect(JSON.parse(fetcher.mock.calls[1][1].body)).toMatchObject({ content: "restored", baseVersion: 2, revised: 0, snapshot: "restore" });
    expect(JSON.parse(fetcher.mock.calls[2][1].body)).toMatchObject({ content: "restored plus author", baseVersion: 3, revised: 2 });
    expect(await drafts.read("c")).toBeNull();
  });

  it("keeps author edits queued if the save after a restore fails", async () => {
    const { drafts } = await import("./local");
    const { syncDrafts } = await import("./sync");
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ version: 3, word_count: 1, updated_at: "now" })))
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValueOnce(new Response(JSON.stringify({ version: 4, word_count: 2, updated_at: "now" })));
    vi.stubGlobal("fetch", fetcher);
    await drafts.write("c", "restored plus author", 2, 2, "restore", "tab-one", "restored");
    expect(await syncDrafts()).toBe("offline");
    expect(await drafts.read("c")).toMatchObject({ content: "restored plus author", baseVersion: 3, revised: 2, snapshot: undefined });
    expect(await syncDrafts()).toBe("done");
    expect(JSON.parse(fetcher.mock.calls[2][1].body)).toMatchObject({ content: "restored plus author", baseVersion: 3, revised: 2 });
    expect(await drafts.read("c")).toBeNull();
  });

  it("waits for its queued acknowledgement, not another chapter's upload, before editor recovery", async () => {
    const { drafts } = await import("./local");
    const { syncDrafts, openEditors } = await import("./sync");
    const { waitForChapterActivity } = await import("./chapterActivity");
    let finish!: (response: Response) => void;
    let finishOther!: (response: Response) => void;
    let started!: () => void;
    const requested = new Promise<void>((resolve) => { started = resolve; });
    vi.stubGlobal("fetch", vi.fn((url: string) => {
      if (url.endsWith("/other")) return new Promise<Response>((resolve) => { finishOther = resolve; });
      started();
      return new Promise<Response>((resolve) => { finish = resolve; });
    }));
    await drafts.write("c", "draft", 2, 4, undefined, "original");
    await drafts.write("other", "another draft", 2, 1, undefined, "another");
    const syncing = syncDrafts();
    await requested;
    openEditors.add("c");
    const recovery = (async () => {
      await waitForChapterActivity("c");
      return drafts.read("c");
    })();
    finish(new Response(JSON.stringify({ version: 3, word_count: 1, updated_at: "now" })));
    expect(await recovery).toBeNull();
    expect(await syncDrafts()).toBe("busy");
    finishOther(new Response(JSON.stringify({ version: 3, word_count: 2, updated_at: "now" })));
    expect(await syncing).toBe("done");
    openEditors.delete("c");
  });

  it("keeps replacement and author saves ordered while another chapter uploads", async () => {
    const { drafts } = await import("./local");
    const { syncDrafts } = await import("./sync");
    await drafts.write("a", "restored plus author", 2, 2, "restore", "owner", "restored");
    await drafts.write("b", "independent", 7, 3, undefined, "other");
    let finishRestore!: (response: Response) => void;
    let bothStarted!: () => void;
    const started = new Promise<void>((resolve) => { bothStarted = resolve; });
    const fetcher = vi.fn((url: string, options: RequestInit) => {
      const body = JSON.parse(options.body as string);
      if (url.endsWith("/b")) {
        bothStarted();
        return Promise.resolve(new Response(JSON.stringify({ version: 8, word_count: 1, updated_at: "now" })));
      }
      if (body.snapshot) return new Promise<Response>((resolve) => { finishRestore = resolve; });
      return Promise.resolve(new Response(JSON.stringify({ version: 4, word_count: 4, updated_at: "now" })));
    });
    vi.stubGlobal("fetch", fetcher);
    const pass = syncDrafts();
    await started;
    expect(fetcher).toHaveBeenCalledTimes(2);
    await drafts.write("a", "restored plus more author", 2, 5, "restore", "owner", "restored");
    finishRestore(new Response(JSON.stringify({ version: 3, word_count: 1, updated_at: "now" })));
    expect(await pass).toBe("done");
    const aSaves = fetcher.mock.calls.filter(([url]) => url.endsWith("/a"))
      .map(([, options]) => JSON.parse(options.body as string));
    expect(aSaves).toEqual([
      expect.objectContaining({ content: "restored", baseVersion: 2, revised: 0, snapshot: "restore" }),
      expect.objectContaining({ content: "restored plus more author", baseVersion: 3, revised: 5 }),
    ]);
    expect(await drafts.all()).toEqual([]);
  });

  it("acknowledges concurrent saves without deleting new ownership, resets or unsent edits", async () => {
    const { drafts, chapters } = await import("./local");
    const { syncDrafts } = await import("./sync");
    for (const id of ["a", "b", "c"]) {
      await drafts.write(id, `sent ${id}`, 2, 4, undefined, "owner", undefined, "before");
      await chapters.write({
        id, project_id: "p", title: id, synopsis: "", position: 0, word_count: 0,
        version: 2, updated_at: "", act_id: null, revision_status: "drafting", content: "cached",
      });
    }
    const finishes: ((response: Response) => void)[] = [];
    let allStarted!: () => void;
    const started = new Promise<void>((resolve) => { allStarted = resolve; });
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => {
      finishes.push(resolve);
      if (finishes.length === 3) allStarted();
    })));
    const pass = syncDrafts();
    await started;
    expect(await drafts.adopt((await drafts.read("a"))!, "new-owner")).toBe(true);
    await drafts.write("a", "new owner text", 2, 7, undefined, "new-owner", undefined, "before");
    await drafts.write("b", "replacement", 2, 0, "restore", "owner", "replacement", "after");
    await drafts.write("c", "sent c plus more", 2, 9, undefined, "owner", undefined, "before");
    for (const finish of finishes) finish(new Response(JSON.stringify({ version: 3, word_count: 2, updated_at: "now" })));
    expect(await pass).toBe("done");
    expect(await drafts.read("a")).toMatchObject({ content: "new owner text", baseVersion: 2, revised: 7, generation: "new-owner" });
    expect(await drafts.read("b")).toMatchObject({ content: "replacement", baseVersion: 2, revised: 0, snapshot: "restore", revisionToken: "after" });
    expect(await drafts.read("c")).toMatchObject({ content: "sent c plus more", baseVersion: 3, revised: 5 });
    for (const id of ["a", "b", "c"]) {
      expect(await chapters.read(id)).toMatchObject({ content: `sent ${id}`, version: 3 });
    }
  });

  it("updates cached chapter statuses atomically for different chapters", async () => {
    const { cache } = await import("./local");
    const chapter = (id: string) => ({
      id, project_id: "p", title: id, synopsis: "", position: 0, word_count: 0,
      version: 0, updated_at: "", act_id: null, revision_status: "drafting" as const,
    });

    await cache.setProject({
      project: { id: "p", title: "Book", created_at: "", updated_at: "", target_words: null, target_date: null, dialect: "american" },
      chapters: [chapter("a"), chapter("b")], acts: [],
    });
    await Promise.all([cache.setChapterStatus("p", "a", "revising"), cache.setChapterStatus("p", "b", "done")]);
    expect((await cache.project("p"))?.chapters.map((c) => c.revision_status)).toEqual(["revising", "done"]);
  });

  it("round-trips an offline attachment list for one novel", async () => {
    const { cache } = await import("./local");
    const attachments = [{
      id: "a1", project_id: "p1", entry_id: "e1", scene_id: null, name: "Map.jpg", caption: "",
      kind: "image" as const, content_type: "image/jpeg", bytes: 42, width: 640, height: 480,
      has_thumb: true, position: 0, created_at: "now", updated_at: "now",
    }];
    await cache.setAttachments("p1", attachments);
    await expect(cache.attachments("p1")).resolves.toEqual(attachments);
    await expect(cache.attachments("p2")).resolves.toBeNull();
  });

  it("sends a persisted offline count once and leaves it queued after failure", async () => {
    const { drafts } = await import("./local");
    const { syncDrafts } = await import("./sync");
    const fetcher = vi.fn()
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValueOnce(new Response(JSON.stringify({ version: 3, word_count: 1, updated_at: "now" })));
    vi.stubGlobal("fetch", fetcher);
    await drafts.write("c", "one", 2, 8);
    expect(await syncDrafts()).toBe("offline");
    expect(await drafts.read("c")).toMatchObject({ revised: 8, baseVersion: 2 });
    expect(await syncDrafts()).toBe("done");
    expect(JSON.parse(fetcher.mock.calls[1][1].body)).toMatchObject({ revised: 8, baseVersion: 2, content: "one" });
    expect(await drafts.read("c")).toBeNull();
    await syncDrafts();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("syncs older drafts without a revised field as zero", async () => {
    const { drafts } = await import("./local");
    const { syncDrafts } = await import("./sync");
    await drafts.write("c", "old", 2);
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("lantern");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("drafts", "readwrite");
      tx.objectStore("drafts").put({ chapterId: "c", content: "old", baseVersion: 2, savedAt: 123 });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ version: 3, word_count: 1, updated_at: "now" })));
    vi.stubGlobal("fetch", fetcher);
    expect(await syncDrafts()).toBe("done");
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toMatchObject({ revised: 0 });
    expect(await drafts.read("c")).toBeNull();
  });

  it("carries moved words, either way from 0, through a save's acknowledgement", async () => {
    const { drafts } = await import("./local");
    await drafts.write("c", "one", 1, 4, undefined, undefined, undefined, undefined, -300);
    const sent = (await drafts.read("c"))!;
    expect(sent).toMatchObject({ revised: 4, moved: -300 });
    await drafts.write("c", "one", 1, 4, undefined, undefined, undefined, undefined, -500);
    await drafts.acknowledge(sent, 2);
    expect(await drafts.read("c")).toMatchObject({ content: "one", baseVersion: 2, revised: 0, moved: -200 });
    await drafts.write("c", "one", 2, 0, undefined, undefined, undefined, undefined, 100);
    await drafts.acknowledge({ ...sent, baseVersion: 2, moved: -200 }, 3);
    expect(await drafts.read("c")).toMatchObject({ baseVersion: 3, moved: 300 });
    await drafts.acknowledge((await drafts.read("c"))!, 4);
    expect(await drafts.read("c")).toBeNull();
  });

  it("sends no moved words with replacement text, and at most what one save can carry", async () => {
    const { draftToSave } = await import("./local");
    const draft = { chapterId: "c", content: "later", baseVersion: 1, savedAt: 1, revised: 2, moved: -70_000 };
    expect(draftToSave({ ...draft, snapshot: "restore", replacementBase: "restored" })).toMatchObject({ content: "restored", revised: 0, moved: 0 });
    expect(draftToSave(draft)).toMatchObject({ content: "later", revised: 2, moved: -50_000 });
    const { moved: _, ...older } = draft;
    expect(draftToSave(older)).toBe(older);
  });

  it("does not let a tab claim a draft whose moved words have changed", async () => {
    const { drafts } = await import("./local");
    await drafts.write("c", "one", 1, 0, undefined, "tab", undefined, undefined, -3);
    const seen = (await drafts.read("c"))!;
    expect(await drafts.adopt({ ...seen, moved: 0 }, "other")).toBe(false);
    expect(await drafts.adopt(seen, "other")).toBe(true);
    expect(await drafts.read("c")).toMatchObject({ moved: -3, generation: "other" });
  });

  it("syncs a closed chapter's moved words once, after a failure and behind a restore", async () => {
    const { drafts } = await import("./local");
    const { syncDrafts } = await import("./sync");
    const saved = (version: number) => new Response(JSON.stringify({ version, word_count: 1, updated_at: "now" }));
    const fetcher = vi.fn()
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValueOnce(saved(3)).mockResolvedValueOnce(saved(4)).mockResolvedValueOnce(saved(5));
    vi.stubGlobal("fetch", fetcher);
    await drafts.write("c", "restored less a passage", 2, 0, "restore", "tab", "restored", undefined, -8);
    expect(await syncDrafts()).toBe("offline");
    expect(await drafts.read("c")).toMatchObject({ moved: -8, snapshot: "restore" });
    expect(await syncDrafts()).toBe("done");
    expect(await drafts.read("c")).toBeNull();
    await drafts.write("c", "typed", 4, 1);
    await syncDrafts();
    const bodies = fetcher.mock.calls.slice(1).map(([, options]) => JSON.parse(options.body));
    expect(bodies[0]).toMatchObject({ content: "restored", snapshot: "restore" });
    expect(bodies[1]).toMatchObject({ content: "restored less a passage", baseVersion: 3, moved: -8 });
    expect(bodies.map((body) => "moved" in body)).toEqual([false, true, false]);
  });

  it("rejects instead of claiming a draft was stored when IndexedDB is unavailable", async () => {
    vi.stubGlobal("indexedDB", { open: () => { throw new Error("blocked"); } });
    const { DraftStorageError, drafts } = await import("./local");

    await expect(drafts.write("chapter-1", "A new scene.", 7)).rejects.toBeInstanceOf(DraftStorageError);
    await expect(drafts.read("chapter-1")).rejects.toBeInstanceOf(DraftStorageError);
    await expect(drafts.all()).rejects.toBeInstanceOf(DraftStorageError);
  });

  it("opens storage again on request after a failed open, without a reload", async () => {
    const working = new IDBFactory();
    let available = false;
    vi.stubGlobal("indexedDB", {
      open: (...args: Parameters<IDBFactory["open"]>) => {
        if (!available) throw new Error("blocked");
        return working.open(...args);
      },
    });
    const { DraftStorageError, drafts, reopenStorage } = await import("./local");

    await expect(drafts.all()).rejects.toBeInstanceOf(DraftStorageError);
    available = true;
    // The failed open is remembered until something asks to try again.
    await expect(drafts.all()).rejects.toBeInstanceOf(DraftStorageError);

    await reopenStorage();
    await expect(drafts.all()).resolves.toEqual([]);
  });

  it("keeps a working connection when asked to reopen", async () => {
    const factory = new IDBFactory();
    const open = vi.spyOn(factory, "open");
    vi.stubGlobal("indexedDB", factory);
    const { drafts, reopenStorage } = await import("./local");

    await drafts.write("chapter-1", "A new scene.", 7);
    await reopenStorage();
    await expect(drafts.all()).resolves.toHaveLength(1);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("opens a fresh connection after the browser closes it", async () => {
    const factory = new IDBFactory();
    const connections: IDBDatabase[] = [];
    const realOpen = factory.open.bind(factory);
    vi.spyOn(factory, "open").mockImplementation((...args) => {
      const req = realOpen(...args);
      req.addEventListener("success", () => connections.push(req.result));
      return req;
    });
    vi.stubGlobal("indexedDB", factory);
    const { drafts } = await import("./local");

    await drafts.write("chapter-1", "A new scene.", 7);
    forceCloseDatabase(connections[0] as unknown as Parameters<typeof forceCloseDatabase>[0]);

    await expect(drafts.all()).resolves.toHaveLength(1);
    expect(connections).toHaveLength(2);
  });

  it("tells an empty draft list apart from one it couldn't read", async () => {
    const { DraftStorageError, drafts } = await import("./local");
    await expect(drafts.all()).resolves.toEqual([]);

    await drafts.write("chapter-1", "A new scene.", 7);
    await expect(drafts.all()).resolves.toMatchObject([{ chapterId: "chapter-1" }]);

    const getAll = vi.spyOn(IDBObjectStore.prototype, "getAll").mockImplementation(() => {
      throw new DOMException("read failed", "UnknownError");
    });
    try {
      await expect(drafts.all()).rejects.toBeInstanceOf(DraftStorageError);
    } finally {
      getAll.mockRestore();
    }
  });

  describe("last chapter storage", () => {
    it("remembers a chapter separately for each novel", async () => {
      const { cache } = await import("./local");

      await cache.setLastChapter("novel-1", "chapter-2");
      await cache.setLastChapter("novel-2", "chapter-3");

      await expect(cache.lastChapter("novel-1")).resolves.toBe("chapter-2");
      await expect(cache.lastChapter("novel-2")).resolves.toBe("chapter-3");
      await expect(cache.lastChapter("novel-3")).resolves.toBeNull();
    });

    it("falls back safely when storage is unavailable", async () => {
      vi.stubGlobal("indexedDB", { open: () => { throw new Error("blocked"); } });
      const { cache } = await import("./local");

      await expect(cache.setLastChapter("novel-1", "chapter-2")).resolves.toBeUndefined();
      await expect(cache.lastChapter("novel-1")).resolves.toBeNull();
    });

    it("uses the cached chapter list to resume or fall back offline", async () => {
      vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
      const { cache } = await import("./local");
      const { loadProject } = await import("./sync");
      const { selectChapter } = await import("./resume");
      const chapter = (id: string) => ({
        id, project_id: "novel-1", title: id, synopsis: "", position: 0,
        word_count: 0, version: 1, updated_at: "", act_id: null, revision_status: "drafting" as const,
      });
      await cache.setProject({
        project: {
          id: "novel-1", title: "Novel", created_at: "", updated_at: "",
          target_words: null, target_date: null, dialect: "american",
        },
        chapters: [chapter("first"), chapter("last")],
        acts: [],
      });
      await cache.setLastChapter("novel-1", "last");

      const loaded = await loadProject("novel-1");
      expect(loaded.offline).toBe(true);
      expect(selectChapter(loaded.data.chapters, undefined, await cache.lastChapter("novel-1"))?.id).toBe("last");

      await cache.setLastChapter("novel-1", "deleted");
      expect(selectChapter(loaded.data.chapters, undefined, await cache.lastChapter("novel-1"))?.id).toBe("first");
    });
  });
});

describe("scene cards on this device", () => {
  it("reads cards kept before plot threads and payoffs existed as having none, and keeps their names", async () => {
    const { cache } = await import("./local");
    const old = { id: "s1", title: "Ferry" };
    const tagged = { id: "s2", title: "Storm", threads: [{ id: "t", resolves: true }], payoffs: [{ id: "k", role: "pay" }] };
    await cache.setScenes("p", { scenes: [old, tagged], placeholders: [] } as unknown as SceneListing);
    expect(await cache.scenes("p")).toEqual({ scenes: [{ ...old, threads: [], payoffs: [] }, tagged], placeholders: [] });
    expect(await cache.scenes("q")).toBeNull();
    const threads = [{ id: "t", project_id: "p", name: "The debt", note: "", position: 0, created_at: "", updated_at: "" }];
    expect(await cache.threads("p")).toBeNull();
    await cache.setThreads("p", threads);
    expect(await cache.threads("p")).toEqual(threads);
    const payoffs = [{ id: "k", project_id: "p", name: "The key", note: "", left_open: false, created_at: "", updated_at: "" }];
    expect(await cache.payoffs("p")).toBeNull();
    await cache.setPayoffs("p", payoffs);
    expect(await cache.payoffs("p")).toEqual(payoffs);
  });
});

describe("chapter versions on this device", () => {
  const chapter = (id: string, project_id: string, version: number) => ({
    id, project_id, version, content: `The text of ${id}.`, title: id, synopsis: "", revision_status: "drafting" as const,
    position: 0, word_count: 4, updated_at: "", act_id: null,
  });

  it("gives one novel's chapter versions without reading any chapter text", async () => {
    const { chapters } = await import("./local");
    await chapters.write(chapter("a1", "novel-a", 3));
    await chapters.write(chapter("a2", "novel-a", 0));
    await chapters.write(chapter("b1", "novel-b", 7));
    const reads = [
      vi.spyOn(IDBObjectStore.prototype, "get"), vi.spyOn(IDBObjectStore.prototype, "getAll"),
      vi.spyOn(IDBObjectStore.prototype, "openCursor"), vi.spyOn(IDBIndex.prototype, "get"),
      vi.spyOn(IDBIndex.prototype, "getAll"), vi.spyOn(IDBIndex.prototype, "openCursor"),
    ];
    const keyCursor = vi.spyOn(IDBIndex.prototype, "openKeyCursor");
    try {
      expect(await chapters.versions("novel-a")).toEqual(new Map([["a1", 3], ["a2", 0]]));
      expect(await chapters.versions("novel-b")).toEqual(new Map([["b1", 7]]));
      expect(await chapters.versions("novel-c")).toEqual(new Map());
      for (const read of reads) expect(read).not.toHaveBeenCalled();
      expect(keyCursor).toHaveBeenCalledTimes(3);
    } finally {
      for (const spy of [...reads, keyCursor]) spy.mockRestore();
    }
  });

  it("has no version for an invalidated chapter until it is fetched again", async () => {
    const { chapters } = await import("./local");
    await chapters.write(chapter("a1", "novel-a", 3));
    await chapters.invalidate("a1");
    expect(await chapters.versions("novel-a")).toEqual(new Map());
    await chapters.restore(chapter("a1", "novel-a", 4));
    expect(await chapters.versions("novel-a")).toEqual(new Map([["a1", 4]]));
  });

  it("keeps drafts, chapters and cached lists when upgrading from version 1, and adds the index", async () => {
    // A device last opened by the previous release.
    const v1 = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("lantern", 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore("drafts", { keyPath: "chapterId" });
        request.result.createObjectStore("chapters", { keyPath: "id" });
        request.result.createObjectStore("cache");
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = v1.transaction(["drafts", "chapters", "cache"], "readwrite");
      tx.objectStore("drafts").put({ chapterId: "a1", content: "Unsaved words.", baseVersion: 3, revised: 2, savedAt: 1 });
      tx.objectStore("chapters").put(chapter("a1", "novel-a", 3));
      tx.objectStore("cache").put([{ id: "novel-a", title: "Novel" }], "shelf");
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    v1.close();

    const { cache, chapters, drafts } = await import("./local");
    expect(await drafts.read("a1")).toMatchObject({ content: "Unsaved words.", baseVersion: 3 });
    expect(await chapters.read("a1")).toMatchObject({ content: "The text of a1.", version: 3 });
    expect(await cache.shelf()).toEqual([{ id: "novel-a", title: "Novel" }]);
    expect(await chapters.versions("novel-a")).toEqual(new Map([["a1", 3]]));

    const upgraded = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("lantern");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    expect(upgraded.version).toBe(2);
    expect([...upgraded.transaction("chapters").objectStore("chapters").indexNames]).toEqual(["project_version"]);
    upgraded.close();
  });

  it("still gives null storage when the upgrade is blocked", async () => {
    const factory = new IDBFactory();
    vi.stubGlobal("indexedDB", factory);
    // Another tab holds version 1 open and never lets go.
    const holder = await new Promise<IDBDatabase>((resolve) => {
      const request = factory.open("lantern", 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore("drafts", { keyPath: "chapterId" });
        request.result.createObjectStore("chapters", { keyPath: "id" });
        request.result.createObjectStore("cache");
      };
      request.onsuccess = () => resolve(request.result);
    });
    const { DraftStorageError, chapters, drafts } = await import("./local");
    await expect(drafts.all()).rejects.toBeInstanceOf(DraftStorageError);
    expect(await chapters.versions("novel-a")).toEqual(new Map());
    holder.close();
  });
});

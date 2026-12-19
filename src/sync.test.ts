import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  saveChapter: vi.fn(),
  draftsAll: vi.fn(),
  draftsClearIf: vi.fn(),
  acknowledge: vi.fn(),
  draftRead: vi.fn(),
  reopenStorage: vi.fn(),
  chapterRead: vi.fn(),
  chapterWrite: vi.fn(),
  scenes: vi.fn(),
  cachedScenes: vi.fn(),
  setScenes: vi.fn(),
}));

vi.mock("./api", () => ({
  api: { saveChapter: mocks.saveChapter, scenes: mocks.scenes },
  ApiError: class ApiError extends Error {
    constructor(public status: number, message: string, public data: Record<string, unknown> | null) {
      super(message);
    }
  },
}));

vi.mock("./local", () => ({
  DraftStorageError: class DraftStorageError extends Error {},
  draftToSave: (draft: { snapshot?: string; replacementBase?: string; content: string; revised?: number }) =>
    draft.snapshot ? { ...draft, content: draft.replacementBase ?? draft.content, revised: 0 } : draft,
  drafts: { all: mocks.draftsAll, read: mocks.draftRead, clearIf: mocks.draftsClearIf, acknowledge: mocks.acknowledge },
  chapters: { read: mocks.chapterRead, write: mocks.chapterWrite },
  reopenStorage: mocks.reopenStorage,
  cache: { scenes: mocks.cachedScenes, setScenes: mocks.setScenes },
}));

import { ApiError } from "./api";
import { DraftStorageError } from "./local";
import { draftReadProblem, loadScenes, moveRetryDelay, openEditors, syncDrafts } from "./sync";
import type { SaveResult } from "../shared/types";
import type { Draft } from "./local";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

const draft = { chapterId: "chapter-1", content: "A draft.", baseVersion: 4, savedAt: 123 };
const saved = { version: 5, word_count: 2, updated_at: "now" };

describe("offline scene list", () => {
  it("remembers a successful list and falls back only when the network is unavailable", async () => {
    const list = { scenes: [], placeholders: [] };
    mocks.scenes.mockResolvedValueOnce(list);
    await expect(loadScenes("p")).resolves.toEqual({ data: list, offline: false });
    expect(mocks.setScenes).toHaveBeenCalledWith("p", list);
    mocks.scenes.mockRejectedValueOnce(new TypeError("offline"));
    mocks.cachedScenes.mockResolvedValueOnce(list);
    await expect(loadScenes("p")).resolves.toEqual({ data: list, offline: true });
    mocks.scenes.mockRejectedValueOnce(new ApiError(403, "denied", null));
    await expect(loadScenes("p")).rejects.toMatchObject({ status: 403 });
    expect(mocks.cachedScenes).toHaveBeenCalledTimes(1);
  });
});

beforeEach(() => {
  vi.clearAllMocks();
  openEditors.clear();
  mocks.draftsAll.mockResolvedValue([draft]);
  mocks.draftsClearIf.mockResolvedValue(undefined);
  mocks.chapterRead.mockResolvedValue({
    id: draft.chapterId,
    project_id: "project-1",
    title: "Chapter 1",
    synopsis: "",
    position: 0,
    word_count: 0,
    version: 4,
    updated_at: "",
    content: "",
  });
  mocks.chapterWrite.mockResolvedValue(undefined);
});

describe("offline draft sync", () => {
  it("uploads eight independent drafts in two waves instead of eight, with at most four active", async () => {
    vi.useFakeTimers();
    try {
      const queue = Array.from({ length: 8 }, (_, i) => ({ ...draft, chapterId: `c${i}` }));
      mocks.draftsAll.mockResolvedValue(queue);
      let active = 0;
      let maximum = 0;
      mocks.saveChapter.mockImplementation(async () => {
        maximum = Math.max(maximum, ++active);
        await new Promise((resolve) => setTimeout(resolve, 100));
        active--;
        return saved;
      });
      const start = Date.now();
      const pass = syncDrafts();
      await vi.advanceTimersByTimeAsync(0);
      expect(mocks.saveChapter).toHaveBeenCalledTimes(4);
      await vi.advanceTimersByTimeAsync(100);
      expect(mocks.saveChapter).toHaveBeenCalledTimes(8);
      await vi.advanceTimersByTimeAsync(100);
      await expect(pass).resolves.toBe("done");
      expect(Date.now() - start).toBe(200); // Serial uploads would take 800 ms.
      expect(maximum).toBe(4);
      for (const queued of queue) expect(mocks.acknowledge).toHaveBeenCalledWith(queued, 5);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops new uploads offline but drains acknowledgements and retains the sync lock", async () => {
    const queue: Draft[] = Array.from({ length: 6 }, (_, i) => ({ ...draft, chapterId: `c${i}` }));
    queue[1] = { ...queue[1], snapshot: "restore", generation: "owner" };
    mocks.draftsAll.mockResolvedValue(queue);
    const requests = Array.from({ length: 4 }, () => deferred<SaveResult>());
    const started = deferred<void>();
    mocks.saveChapter.mockImplementation((id: string) => {
      if (id === "c3") started.resolve();
      return requests[Number(id.slice(1))].promise;
    });
    mocks.draftRead.mockResolvedValue({ ...queue[1], snapshot: undefined, baseVersion: 5 });
    const acknowledgement = deferred<void>();
    mocks.acknowledge.mockImplementation((sent: { chapterId: string }) =>
      sent.chapterId === "c2" ? acknowledgement.promise : Promise.resolve());
    const pass = syncDrafts();
    await started.promise;
    requests[0].reject(new TypeError("offline"));
    await Promise.resolve();
    await Promise.resolve();
    requests[1].resolve(saved);
    requests[2].resolve(saved);
    requests[3].resolve(saved);
    const drained = deferred<void>();
    void pass.then(() => drained.resolve());
    const finished = vi.fn();
    void drained.promise.then(finished);
    await expect(syncDrafts()).resolves.toBe("busy");
    await vi.waitFor(() => expect(mocks.acknowledge).toHaveBeenCalledTimes(3));
    expect(finished).not.toHaveBeenCalled();
    acknowledgement.resolve();
    await expect(pass).resolves.toBe("offline");
    expect(mocks.saveChapter).toHaveBeenCalledTimes(4);
    expect(mocks.acknowledge).not.toHaveBeenCalledWith(queue[0], 5);
    mocks.draftsAll.mockResolvedValue([queue[0], queue[4], queue[5]]);
    mocks.saveChapter.mockResolvedValue(saved);
    await expect(syncDrafts()).resolves.toBe("done");
    expect(mocks.saveChapter).toHaveBeenCalledTimes(7);
  });

  it("rechecks open editors before queued uploads and replacement follow-up saves", async () => {
    const queue: Draft[] = Array.from({ length: 6 }, (_, i) => ({ ...draft, chapterId: `c${i}` }));
    queue[1] = { ...queue[1], snapshot: "restore", generation: "owner" };
    mocks.draftsAll.mockResolvedValue(queue);
    mocks.draftRead.mockResolvedValue({ ...queue[1], snapshot: undefined, baseVersion: 5 });
    openEditors.add("c0");
    const release = deferred<SaveResult>();
    const started = deferred<void>();
    mocks.saveChapter.mockImplementation(() => {
      if (mocks.saveChapter.mock.calls.length === 4) started.resolve();
      return release.promise;
    });
    const pass = syncDrafts();
    await started.promise;
    openEditors.add("c1");
    openEditors.add("c5");
    release.resolve(saved);
    await expect(pass).resolves.toBe("done");
    expect(mocks.saveChapter.mock.calls.map(([id]) => id)).toEqual(["c1", "c2", "c3", "c4"]);
  });

  it("leaves concurrent API failures queued and retries a lock without blocking other chapters", async () => {
    vi.useFakeTimers();
    try {
      const queue = Array.from({ length: 6 }, (_, i) => ({ ...draft, chapterId: `c${i}` }));
      mocks.draftsAll.mockResolvedValue(queue);
      const held = deferred<SaveResult>();
      mocks.saveChapter.mockImplementation((id: string) => {
        if (id === "c0") return Promise.reject(new ApiError(423, "moving", { retryAfter: 1 }));
        if (id === "c1") return Promise.reject(new ApiError(409, "conflict", null));
        if (id === "c2") return Promise.reject(new ApiError(404, "deleted", null));
        if (id === "c3") return Promise.reject(new ApiError(500, "failed", null));
        return held.promise;
      });
      const pass = syncDrafts();
      await vi.advanceTimersByTimeAsync(0);
      expect(mocks.saveChapter).toHaveBeenCalledTimes(6);
      await vi.advanceTimersByTimeAsync(1000);
      expect(mocks.saveChapter).toHaveBeenCalledTimes(6); // Retry found the pass busy.
      held.resolve(saved);
      await expect(pass).resolves.toBe("done");
      expect(mocks.acknowledge).toHaveBeenCalledTimes(2);
      mocks.draftsAll.mockResolvedValue([queue[0]]);
      mocks.saveChapter.mockResolvedValue(saved);
      await vi.advanceTimersByTimeAsync(1000);
      expect(mocks.saveChapter).toHaveBeenCalledTimes(7);
      expect(mocks.acknowledge).toHaveBeenCalledWith(queue[0], 5);
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears and updates the cached chapter after a successful save", async () => {
    const result = { version: 5, word_count: 2, updated_at: "now" };
    mocks.saveChapter.mockResolvedValue(result);

    await expect(syncDrafts()).resolves.toBe("done");

    expect(mocks.saveChapter).toHaveBeenCalledWith(
      draft.chapterId,
      draft.content,
      draft.baseVersion,
      { writtenAt: draft.savedAt, revised: 0 },
    );
    expect(mocks.acknowledge).toHaveBeenCalledWith(draft, 5);
    expect(mocks.chapterWrite).toHaveBeenCalledWith(
      expect.objectContaining({ ...result, content: draft.content }),
    );
  });

  it("leaves a draft to the editor holding its chapter open in another tab", async () => {
    // A stand-in for navigator.locks: shared holders are the editors open in any tab.
    const holders = new Map<string, number>();
    const locks = {
      request: async (name: string, options: LockOptions, callback: (lock: Lock | null) => Promise<unknown>) => {
        const held = holders.get(name) ?? 0;
        if (options.ifAvailable && held > 0) return callback(null);
        holders.set(name, held + 1);
        try { return await callback({ name, mode: options.mode ?? "exclusive" }); } finally { holders.set(name, (holders.get(name) ?? 1) - 1); }
      },
    };
    vi.stubGlobal("navigator", { locks });
    try {
      mocks.saveChapter.mockResolvedValue(saved);
      // "Another tab": a shared lock taken directly, not through this tab's openEditors.
      let closeOtherTab = () => {};
      void locks.request(`lantern:chapter:${draft.chapterId}`, { mode: "shared" }, () => new Promise<void>((resolve) => { closeOtherTab = resolve; }));
      await expect(syncDrafts()).resolves.toBe("done");
      expect(mocks.saveChapter).not.toHaveBeenCalled();

      closeOtherTab();
      await Promise.resolve();
      await expect(syncDrafts()).resolves.toBe("done");
      expect(mocks.saveChapter).toHaveBeenCalledTimes(1);

      // This tab's own editor holds the same lock while open, and lets go on closing.
      mocks.saveChapter.mockClear();
      openEditors.add(draft.chapterId);
      expect(holders.get(`lantern:chapter:${draft.chapterId}`)).toBe(1);
      openEditors.delete(draft.chapterId);
      await Promise.resolve();
      expect(holders.get(`lantern:chapter:${draft.chapterId}`)).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps a conflicting draft for the writer to resolve", async () => {
    mocks.saveChapter.mockRejectedValue(new ApiError(409, "conflict", { version: 5 }));

    await syncDrafts();

    expect(mocks.draftsClearIf).not.toHaveBeenCalled();
    expect(mocks.chapterWrite).not.toHaveBeenCalled();
  });

  it("sends a queued revision count and keeps it on failure", async () => {
    const queued = { ...draft, revised: 8 };
    mocks.draftsAll.mockResolvedValue([queued]);
    mocks.saveChapter.mockRejectedValueOnce(new ApiError(423, "moving", { retryAfter: 60 }))
      .mockResolvedValueOnce({ version: 5, word_count: 2, updated_at: "now" });
    await syncDrafts();
    expect(mocks.acknowledge).not.toHaveBeenCalled();
    await syncDrafts();
    expect(mocks.saveChapter).toHaveBeenLastCalledWith(queued.chapterId, queued.content, queued.baseVersion, { writtenAt: queued.savedAt, revised: 8 });
    expect(mocks.acknowledge).toHaveBeenCalledTimes(1);
    expect(mocks.acknowledge).toHaveBeenCalledWith(queued, 5);
  });

  it("keeps a locked draft and retries it after the requested delay", async () => {
    vi.useFakeTimers();
    try {
      mocks.saveChapter.mockRejectedValueOnce(new ApiError(423, "moving", { retryAfter: 3 }))
        .mockResolvedValue({ version: 5, word_count: 2, updated_at: "now" });
      await syncDrafts();
      expect(mocks.draftsClearIf).not.toHaveBeenCalled();
      expect(moveRetryDelay(new ApiError(423, "moving", { retryAfter: 3 }))).toBe(3000);
      await vi.advanceTimersByTimeAsync(3000);
      expect(mocks.saveChapter).toHaveBeenCalledTimes(2);
      expect(mocks.acknowledge).toHaveBeenCalledWith(draft, 5);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports a storage failure instead of treating it as an empty queue", async () => {
    mocks.draftsAll.mockRejectedValue(new DraftStorageError("couldn't read drafts"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await expect(syncDrafts()).resolves.toBe("storage-error");

    expect(mocks.saveChapter).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("flags unreadable drafts for the notice until a later read succeeds", async () => {
    mocks.saveChapter.mockResolvedValue({ version: 5, word_count: 2, updated_at: "now" });
    await syncDrafts(); // start from a good read
    expect(draftReadProblem.get()).toBe(false);
    const listener = vi.fn();
    const stop = draftReadProblem.subscribe(listener);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mocks.draftsAll.mockRejectedValueOnce(new DraftStorageError("couldn't read drafts"));

    await syncDrafts();
    expect(draftReadProblem.get()).toBe(true);

    await syncDrafts();
    expect(draftReadProblem.get()).toBe(false);
    expect(listener).toHaveBeenCalledTimes(2);

    stop();
    warn.mockRestore();
  });

  it("reports an empty queue as done", async () => {
    mocks.draftsAll.mockResolvedValue([]);

    await expect(syncDrafts()).resolves.toBe("done");
  });

  it("reports offline when the server can't be reached", async () => {
    mocks.saveChapter.mockRejectedValue(new TypeError("Failed to fetch"));

    await expect(syncDrafts()).resolves.toBe("offline");
    expect(mocks.draftsClearIf).not.toHaveBeenCalled();
  });

  it("reopens storage that failed earlier before reading the queue", async () => {
    const order: string[] = [];
    mocks.reopenStorage.mockImplementation(async () => void order.push("reopen"));
    mocks.draftsAll.mockImplementation(async () => {
      order.push("read");
      return [];
    });

    await expect(syncDrafts()).resolves.toBe("done");
    expect(order).toEqual(["reopen", "read"]);
  });
});

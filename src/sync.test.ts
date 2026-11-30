import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  saveChapter: vi.fn(),
  draftsAll: vi.fn(),
  draftsClearIf: vi.fn(),
  acknowledge: vi.fn(),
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
  drafts: { all: mocks.draftsAll, clearIf: mocks.draftsClearIf, acknowledge: mocks.acknowledge },
  chapters: { read: mocks.chapterRead, write: mocks.chapterWrite },
  reopenStorage: mocks.reopenStorage,
  cache: { scenes: mocks.cachedScenes, setScenes: mocks.setScenes },
}));

import { ApiError } from "./api";
import { DraftStorageError } from "./local";
import { draftReadProblem, loadScenes, moveRetryDelay, syncDrafts } from "./sync";

const draft = { chapterId: "chapter-1", content: "A draft.", baseVersion: 4, savedAt: 123 };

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

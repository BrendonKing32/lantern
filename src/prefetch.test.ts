// Prefetch on opening a novel, against real IndexedDB storage (fake-indexeddb) with the API stubbed.
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChapterWithContent, ProjectDetail } from "../shared/types";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

const chapter = (id: string, project_id: string, version: number): ChapterWithContent => ({
  id, project_id, version, content: `The text of ${id} at ${version}.`, title: id, synopsis: "", revision_status: "drafting",
  position: 0, word_count: 6, updated_at: "", act_id: null,
});

const detail = (chapters: ChapterWithContent[]) => ({
  project: { id: "novel-a", title: "Novel", created_at: "", updated_at: "", target_words: null, target_date: null, dialect: "american" },
  chapters: chapters.map(({ content: _content, ...meta }) => meta),
  acts: [],
}) as unknown as ProjectDetail;

async function setup() {
  vi.resetModules();
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  vi.stubGlobal("localStorage", { length: 0, key: () => null, getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
  const { api } = await import("./api");
  const local = await import("./local");
  const sync = await import("./sync");
  return { api, ...local, ...sync };
}

describe("prefetching a novel's chapters", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("downloads only this novel's missing or stale chapters", async () => {
    const { api, chapters, loadProject } = await setup();
    await chapters.write(chapter("current", "novel-a", 2));
    await chapters.write(chapter("stale", "novel-a", 1));
    await chapters.write(chapter("elsewhere", "novel-b", 9));
    const server = [chapter("current", "novel-a", 2), chapter("stale", "novel-a", 2), chapter("missing", "novel-a", 0)];
    vi.spyOn(api, "getProject").mockResolvedValue(detail(server));
    const getChapter = vi.spyOn(api, "getChapter").mockImplementation(async (id) => server.find((c) => c.id === id)!);

    await loadProject("novel-a");
    await vi.waitFor(async () => expect(await chapters.versions("novel-a")).toEqual(new Map([["current", 2], ["stale", 2], ["missing", 0]])));
    expect(getChapter.mock.calls.map(([id]) => id).sort()).toEqual(["missing", "stale"]);
    expect(await chapters.read("elsewhere")).toMatchObject({ version: 9 });
  });

  it("keeps a prefetch started before the chapter was forgotten from restoring its text", async () => {
    const { api, chapters, forgetChapter, loadProject } = await setup();
    const server = [chapter("a1", "novel-a", 3)];
    vi.spyOn(api, "getProject").mockResolvedValue(detail(server));
    let answer!: (c: ChapterWithContent) => void;
    const getChapter = vi.spyOn(api, "getChapter").mockImplementation(() => new Promise((resolve) => { answer = resolve; }));

    await loadProject("novel-a");
    await vi.waitFor(() => expect(getChapter).toHaveBeenCalledTimes(1));
    await forgetChapter("a1");
    answer(server[0]);
    // Let the prefetch finish its restore attempt.
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await chapters.read("a1")).toBeNull();
    expect(await chapters.versions("novel-a")).toEqual(new Map());
  });

  it.each(["prefetch", "foreground"])("shares an overlapping %s read and still stores the whole novel offline", async (first) => {
    const { api, chapters, loadProject, loadChapter } = await setup();
    const server = Array.from({ length: 7 }, (_, i) => chapter(`a${i}`, "novel-a", 2));
    const selected = deferred<ChapterWithContent>();
    vi.spyOn(api, "getProject").mockResolvedValue(detail(server));
    const getChapter = vi.spyOn(api, "getChapter").mockImplementation(async (id) =>
      id === "a0" ? selected.promise : server.find((c) => c.id === id)!);

    if (first === "prefetch") {
      await loadProject("novel-a");
      await vi.waitFor(() => expect(getChapter).toHaveBeenCalledWith("a0"));
    }
    const foreground = loadChapter("a0", 2);
    if (first === "foreground") await loadProject("novel-a");
    await vi.waitFor(() => expect(getChapter).toHaveBeenCalledTimes(7));
    expect(getChapter.mock.calls.filter(([id]) => id === "a0")).toHaveLength(1);

    selected.resolve(server[0]);
    await expect(foreground).resolves.toEqual({ data: server[0], offline: false });
    await vi.waitFor(async () => expect((await chapters.versions("novel-a")).size).toBe(7));
    getChapter.mockRejectedValue(new TypeError("offline"));
    for (const c of server) {
      await expect(loadChapter(c.id)).resolves.toEqual({ data: c, offline: true });
    }
  });

  it("starts a selected chapter outside the busy prefetch batch without waiting for a slot", async () => {
    const { api, chapters, loadProject, loadChapter } = await setup();
    const server = Array.from({ length: 5 }, (_, i) => chapter(`a${i}`, "novel-a", 2));
    const pending = server.map(() => deferred<ChapterWithContent>());
    vi.spyOn(api, "getProject").mockResolvedValue(detail(server));
    const getChapter = vi.spyOn(api, "getChapter").mockImplementation((id) =>
      pending[server.findIndex((c) => c.id === id)].promise);

    await loadProject("novel-a");
    await vi.waitFor(() => expect(getChapter).toHaveBeenCalledTimes(4));
    const foreground = loadChapter("a4", 2);
    expect(getChapter).toHaveBeenCalledTimes(5);
    pending[4].resolve(server[4]);
    await expect(foreground).resolves.toEqual({ data: server[4], offline: false });
    for (let i = 0; i < 4; i++) pending[i].resolve(server[i]);
    await vi.waitFor(async () => expect((await chapters.versions("novel-a")).size).toBe(5));
  });

  it("reads again instead of reusing an in-flight result older than the editor's known version", async () => {
    const { api, chapters, loadProject, loadChapter } = await setup();
    const old = chapter("a1", "novel-a", 2);
    const fresh = chapter("a1", "novel-a", 3);
    const pending = deferred<ChapterWithContent>();
    vi.spyOn(api, "getProject").mockResolvedValue(detail([old]));
    const getChapter = vi.spyOn(api, "getChapter").mockReturnValueOnce(pending.promise).mockResolvedValue(fresh);
    await loadProject("novel-a");
    await vi.waitFor(() => expect(getChapter).toHaveBeenCalledTimes(1));

    const foreground = loadChapter("a1", 3);
    pending.resolve(old);
    await expect(foreground).resolves.toEqual({ data: fresh, offline: false });
    expect(getChapter).toHaveBeenCalledTimes(2);
    await vi.waitFor(async () => expect(await chapters.read("a1")).toEqual(fresh));

    const newer = chapter("a1", "novel-a", 4);
    getChapter.mockResolvedValue(newer);
    await expect(loadChapter("a1", 3)).resolves.toEqual({ data: newer, offline: false });
    expect(getChapter).toHaveBeenCalledTimes(3);
    await vi.waitFor(async () => expect(await chapters.read("a1")).toEqual(newer));
  });

  it("does not join an invalidated read or let its cleanup remove the replacement read", async () => {
    const { api, chapters, forgetChapter, loadProject, loadChapter } = await setup();
    const old = chapter("a1", "novel-a", 2);
    const fresh = chapter("a1", "novel-a", 3);
    const before = deferred<ChapterWithContent>();
    const after = deferred<ChapterWithContent>();
    vi.spyOn(api, "getProject").mockResolvedValue(detail([old]));
    const getChapter = vi.spyOn(api, "getChapter").mockReturnValueOnce(before.promise).mockReturnValue(after.promise);
    await loadProject("novel-a");
    await vi.waitFor(() => expect(getChapter).toHaveBeenCalledTimes(1));
    await forgetChapter("a1");
    const foreground = loadChapter("a1", 3);
    expect(getChapter).toHaveBeenCalledTimes(2);

    before.resolve(old);
    await before.promise;
    expect(await chapters.read("a1")).toBeNull();
    const overlapping = loadChapter("a1", 3);
    expect(getChapter).toHaveBeenCalledTimes(2);
    after.resolve(fresh);
    await expect(foreground).resolves.toEqual({ data: fresh, offline: false });
    await expect(overlapping).resolves.toEqual({ data: fresh, offline: false });
    await vi.waitFor(async () => expect(await chapters.read("a1")).toEqual(fresh));
  });

  it("keeps a newer saved copy when an overlapping read finishes later", async () => {
    const { api, chapters, loadProject, loadChapter, rememberSaved } = await setup();
    const old = chapter("a1", "novel-a", 2);
    await chapters.write(chapter("a1", "novel-a", 1));
    const pending = deferred<ChapterWithContent>();
    vi.spyOn(api, "getProject").mockResolvedValue(detail([old]));
    const getChapter = vi.spyOn(api, "getChapter").mockReturnValue(pending.promise);
    await loadProject("novel-a");
    await vi.waitFor(() => expect(getChapter).toHaveBeenCalledTimes(1));
    const foreground = loadChapter("a1", 2);
    await rememberSaved("a1", "New writing.", { version: 3, word_count: 2, updated_at: "now" });
    pending.resolve(old);
    await foreground;
    // Queue a read after both restore attempts.
    expect(await chapters.read("a1")).toMatchObject({ version: 3, content: "New writing." });
    expect(getChapter).toHaveBeenCalledTimes(1);
  });

  it.each(["network", "API"])("releases a shared failed %s read and preserves fallback semantics", async (failure) => {
    const { api, chapters, loadProject, loadChapter } = await setup();
    const { ApiError } = await import("./api");
    const saved = chapter("a1", "novel-a", 1);
    const fresh = chapter("a1", "novel-a", 2);
    await chapters.write(saved);
    const pending = deferred<ChapterWithContent>();
    vi.spyOn(api, "getProject").mockResolvedValue(detail([fresh]));
    const getChapter = vi.spyOn(api, "getChapter").mockReturnValueOnce(pending.promise).mockResolvedValue(fresh);
    await loadProject("novel-a");
    await vi.waitFor(() => expect(getChapter).toHaveBeenCalledTimes(1));
    const foreground = loadChapter("a1", 2);
    const result = failure === "network"
      ? expect(foreground).resolves.toEqual({ data: saved, offline: true })
      : expect(foreground).rejects.toMatchObject({ status: 403 });
    pending.reject(failure === "network" ? new TypeError("offline") : new ApiError(403, "denied", null));
    await result;
    expect(getChapter).toHaveBeenCalledTimes(1);

    await expect(loadChapter("a1", 2)).resolves.toEqual({ data: fresh, offline: false });
    expect(getChapter).toHaveBeenCalledTimes(2);
    await vi.waitFor(async () => expect(await chapters.read("a1")).toEqual(fresh));
  });
});

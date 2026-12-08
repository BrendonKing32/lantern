// Prefetch on opening a novel, against real IndexedDB storage (fake-indexeddb) with the API stubbed.
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChapterWithContent, ProjectDetail } from "../shared/types";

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
});

import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Act, BibleEntry, ChapterMeta, ChapterWithContent } from "../shared/types";

const chapter = (id: string, over: Partial<ChapterWithContent> = {}): ChapterWithContent => ({
  id, project_id: "p", version: 1, content: `Saved ${id}.`, title: id, synopsis: "", revision_status: "drafting",
  position: 0, word_count: 2, updated_at: "", act_id: null, ...over,
}) as ChapterWithContent;
const entry = { id: "e1", project_id: "p", kind: "character", name: "Mara", aliases: [], body: "", born: "", created_at: "", updated_at: "" } as BibleEntry;

function storage() {
  const held = new Map<string, string>();
  return { getItem: (k: string) => held.get(k) ?? null, setItem: (k: string, v: string) => void held.set(k, v) };
}

async function setup() {
  vi.resetModules();
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  vi.stubGlobal("localStorage", { length: 0, key: () => null, getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
  vi.stubGlobal("sessionStorage", storage());
  const { api, ApiError } = await import("./api");
  return { api, ApiError, ...(await import("./local")), ...(await import("./sync")), ...(await import("./reference")) };
}

beforeEach(() => vi.restoreAllMocks());

describe("the reference kept in this tab", () => {
  it("is kept for each novel, open or closed", async () => {
    const { keepReference, readKeptReference } = await setup();
    expect(readKeptReference("p")).toEqual({ open: false, reference: null });
    keepReference("p", { open: true, reference: { kind: "chapter", id: "c1" } });
    keepReference("q", { open: false, reference: { kind: "entry", id: "e1" } });
    expect(readKeptReference("p")).toEqual({ open: true, reference: { kind: "chapter", id: "c1" } });
    expect(readKeptReference("q")).toEqual({ open: false, reference: { kind: "entry", id: "e1" } });
  });

  it("starts without one when what's kept can't be used", async () => {
    const { parseReference, readKeptReference } = await setup();
    sessionStorage.setItem("lantern:reference:p", "{nonsense");
    expect(readKeptReference("p")).toEqual({ open: false, reference: null });
    vi.stubGlobal("sessionStorage", { getItem: () => { throw new Error("blocked"); } });
    expect(readKeptReference("p")).toEqual({ open: false, reference: null });
    for (const bad of ["", "chapter:", "letter:1", null, 4]) expect(parseReference(bad)).toBeNull();
  });
});

describe("finding it", () => {
  const acts = [{ id: "a1", title: "Storm", position: 0 }, { id: "a2", title: "Empty", position: 1 }] as Act[];
  const list: ChapterMeta[] = [chapter("The pier", { act_id: "a1" }), chapter("Chapter 1")];

  it("groups chapters by act, numbered as in the chapter list", async () => {
    const { referenceOutline } = await setup();
    expect(referenceOutline(list, acts)).toEqual([
      { id: "", label: "Chapters", chapters: [{ id: "Chapter 1", title: "Chapter 1", number: 1 }] },
      { id: "act:a1", label: "Storm", chapters: [{ id: "The pier", title: "The pier", number: 2 }] },
    ]);
  });

  it("names the pane after what it shows", async () => {
    const { findReference, referenceLabel, referenceOutline } = await setup();
    const label = (kind: "chapter" | "entry", id: string) =>
      referenceLabel(findReference({ kind, id }, referenceOutline(list, acts), [entry], true));
    expect(label("chapter", "The pier")).toBe("Reference: Chapter 2, The pier");
    expect(label("chapter", "Chapter 1")).toBe("Reference: Chapter 1");
    expect(label("entry", "e1")).toBe("Reference: Mara");
    expect(label("entry", "gone")).toBe("Reference");
  });

  it("knows a deleted one from an entry that hasn't loaded", async () => {
    const { findReference, referenceOutline } = await setup();
    const outline = referenceOutline(list, acts);
    expect(findReference({ kind: "chapter", id: "gone" }, outline, [], true)).toEqual({ state: "deleted", kind: "chapter" });
    expect(findReference({ kind: "entry", id: "e1" }, outline, [], false)).toEqual({ state: "waiting" });
    expect(findReference({ kind: "entry", id: "e1" }, outline, [], true)).toEqual({ state: "deleted", kind: "entry" });
    expect(findReference(null, outline, [], true)).toEqual({ state: "none" });
  });
});

describe("reading a chapter", () => {
  it("shows writing not saved yet instead of the server's text", async () => {
    const { api, chapters, drafts, readReferenceChapter } = await setup();
    const get = vi.spyOn(api, "getChapter").mockResolvedValue(chapter("c"));
    await chapters.write(chapter("c"));
    await drafts.write("c", "Saved c. And more.", 1);
    expect(await readReferenceChapter("c", 1, false)).toEqual({ content: "Saved c. And more.", unsaved: true });
    expect(get).not.toHaveBeenCalled();
  });

  it("shows the saved copy of the chapter being written, draft or not", async () => {
    const { api, drafts, readReferenceChapter } = await setup();
    vi.spyOn(api, "getChapter").mockResolvedValue(chapter("c"));
    await drafts.write("c", "Half a sent", 1);
    expect(await readReferenceChapter("c", 1, true)).toEqual({ content: "Saved c.", unsaved: false });
  });

  it("doesn't call a draft unsaved when it says what the saved copy says", async () => {
    const { api, chapters, drafts, readReferenceChapter } = await setup();
    vi.spyOn(api, "getChapter").mockResolvedValue(chapter("c"));
    await chapters.write(chapter("c"));
    await drafts.write("c", "Saved c.", 1, 3);
    expect(await readReferenceChapter("c", 1, false)).toEqual({ content: "Saved c.", unsaved: false });
  });

  it("reads again when the answer is older than the version the novel knows", async () => {
    const { api, readReferenceChapter } = await setup();
    let first!: (c: ChapterWithContent) => void;
    vi.spyOn(api, "getChapter")
      .mockImplementationOnce(() => new Promise((resolve) => { first = resolve; }))
      .mockResolvedValue(chapter("c", { version: 2, content: "Newer." }));
    const before = readReferenceChapter("c", 1, true);
    await vi.waitFor(() => expect(api.getChapter).toHaveBeenCalledTimes(1));
    const after = readReferenceChapter("c", 2, true); // a save finished while the first was reading
    first(chapter("c"));
    expect((await before).content).toBe("Saved c.");
    expect((await after).content).toBe("Newer.");
  });

  it("falls back to this device offline, and fails when it has no copy", async () => {
    const { api, chapters, readReferenceChapter } = await setup();
    vi.spyOn(api, "getChapter").mockRejectedValue(new TypeError("offline"));
    await chapters.write(chapter("c", { content: "One.\r\nTwo." }));
    expect(await readReferenceChapter("c", 1, false)).toEqual({ content: "One.\nTwo.", unsaved: false });
    await expect(readReferenceChapter("other", 1, false)).rejects.toThrow("offline");
  });

  it("notices when unsaved writing on screen has been saved or changed", async () => {
    const { drafts, unsavedMoved } = await setup();
    await drafts.write("c", "More.", 1);
    expect(await unsavedMoved("c", "More.")).toBe(false);
    expect(await unsavedMoved("c", "Other.")).toBe(true);
    await drafts.clear("c");
    expect(await unsavedMoved("c", "More.")).toBe(true);
  });
});

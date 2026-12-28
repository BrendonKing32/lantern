import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChapterMeta, ChapterWithContent, SceneMeta } from "../shared/types";
import { ApiError, INVALID_RESPONSE } from "./api";
import type { HeldText } from "./components/editorControls";
import { chapters, drafts } from "./local";
import {
  afterJoin, afterSplit, holdChapters, planJoin, planSplit, refillChapters, sendChange, withNewerSaves, type HeldChapter,
} from "./splitJoin";
import { openEditors } from "./sync";

const getChapter = vi.hoisted(() => vi.fn());
const saveChapter = vi.hoisted(() => vi.fn());
vi.mock("./api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./api")>();
  return { ...actual, api: { ...actual.api, getChapter, saveChapter } };
});

const chapter = (id: string, fields: Partial<ChapterMeta> = {}): ChapterMeta => ({
  id, project_id: "p", title: id.toUpperCase(), synopsis: "", position: 0, word_count: 1, version: 1, updated_at: "", act_id: null,
  revision_status: "drafting", ...fields,
});
const server = new Map<string, ChapterWithContent>();
const held = (id: string, text: string, fields: Partial<HeldText> = {}): HeldChapter =>
  ({ chapter: chapter(id), text, version: 1, unchanged: () => true, release: () => {}, ...fields });

const indexedDB = new IDBFactory();
beforeEach(async () => {
  vi.stubGlobal("localStorage", { length: 0, key: () => null, getItem: () => null, removeItem: () => {} });
  vi.stubGlobal("indexedDB", indexedDB);
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  vi.stubGlobal("navigator", { onLine: true });
  server.clear();
  for (const id of ["a", "b"]) {
    server.set(id, { ...chapter(id), content: `Text ${id}.` });
    await drafts.clear(id);
    await chapters.restore(server.get(id)!);
  }
  openEditors.clear();
  getChapter.mockReset().mockImplementation(async (id: string) => server.get(id));
  saveChapter.mockReset().mockImplementation(async (id: string, content: string, baseVersion: number) => {
    server.set(id, { ...server.get(id)!, content, version: baseVersion + 1 });
    return { version: baseVersion + 1, word_count: 1, updated_at: "" };
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("holding chapters", () => {
  it("saves a closed chapter's draft first, and gives them back in order", async () => {
    await drafts.write("b", "Newer b.", 1);
    const hold = vi.fn(async () => held("a", "Text a.", { version: 4 }));
    const result = await holdChapters([chapter("a"), chapter("b")], { id: "a", hold });
    expect(result.map((h) => [h.chapter.id, h.text, h.version])).toEqual([["a", "Text a.", 4], ["b", "Newer b.", 2]]);
    expect(await drafts.read("b")).toBeNull();
    expect(saveChapter).toHaveBeenCalledBefore(hold);
  });

  it("names the chapter that can't be saved, without holding the open one", async () => {
    await drafts.write("b", "Newer b.", 0, 3);
    const hold = vi.fn();
    await expect(holdChapters([chapter("a"), chapter("b")], { id: "a", hold })).rejects.toThrow("Save B first");
    expect(hold).not.toHaveBeenCalled();
  });
});

describe("sending", () => {
  const send = (list: HeldChapter[], request: () => Promise<unknown>, again = false) => sendChange("join", list, request, again);
  const pair = () => [held("a", "Text a."), held("b", "Text b.")];
  const refusal = async (status: number, data: Record<string, unknown> | null, again = false) =>
    send(pair(), () => Promise.reject(new ApiError(status, String(data?.error ?? "Bad gateway"), data)), again);

  it("has dropped this device's copies before the request goes, and one kept meanwhile after it", async () => {
    const outcome = await send(pair(), async () => {
      expect(await chapters.read("a")).toBeNull();
      expect(await chapters.read("b")).toBeNull();
      await chapters.write(server.get("a")!); // a read that was already on its way
      return "joined";
    });
    expect(outcome).toEqual({ kind: "done", result: "joined" });
    expect(await chapters.read("a")).toBeNull();
    server.set("a", { ...server.get("a")!, content: "Joined.", version: 2 });
    await refillChapters(["a"]);
    expect(await chapters.read("a")).toMatchObject({ content: "Joined.", version: 2 });
  });

  it("drops them after a lost answer too", async () => {
    expect(await send(pair(), () => Promise.reject(new TypeError("Failed to fetch")))).toMatchObject({ kind: "unheard" });
    expect(await chapters.read("a")).toBeNull();
    expect(await chapters.read("b")).toBeNull();
  });

  it("doesn't send with writing that isn't saved, and keeps it", async () => {
    const request = vi.fn();
    await drafts.write("b", "Text b. More.", 1);
    expect(await send(pair(), request)).toMatchObject({ kind: "refused", message: expect.stringContaining("“B” has writing that isn't saved yet") });
    expect(await drafts.read("b")).toMatchObject({ content: "Text b. More." });
    await drafts.clear("b");
    expect(await send([held("a", "Text a.", { unchanged: () => false }), held("b", "Text b.")], request)).toMatchObject({ kind: "refused" });
    // The words are saved, but not yet counted.
    await drafts.write("a", "Text a.", 1, 2);
    expect(await send(pair(), request)).toMatchObject({ kind: "refused" });
    expect(request).not.toHaveBeenCalled();
  });

  it("clears a draft that says only what's saved, and keeps one typed during the request", async () => {
    await drafts.write("a", "Text a.", 1);
    await send(pair(), async () => {
      expect(await drafts.read("a")).toBeNull();
      await drafts.write("a", "Text a. Typed.", 1);
    });
    expect(await drafts.read("a")).toMatchObject({ content: "Text a. Typed.", baseVersion: 1 });
  });

  it("offers the same request again only when it may have worked", async () => {
    expect(await refusal(502, null)).toMatchObject({ kind: "unheard" });
    expect(await refusal(500, { error: "Server error" })).toMatchObject({ kind: "unheard" });
    expect(await refusal(200, { error: "?", code: INVALID_RESPONSE })).toMatchObject({ kind: "unheard" });
    // Lost, then refused for now: the first may still have worked.
    expect(await refusal(423, { error: "A scene is being moved", retryAfter: 4 }, true)).toMatchObject({ kind: "unheard" });
    expect(await refusal(409, { error: "?", code: "split_reused" }, true)).toMatchObject({ kind: "stopped", message: expect.stringContaining("may have joined the chapters") });
  });

  it("says what to do about each refusal", async () => {
    const message = async (status: number, data: Record<string, unknown>) => {
      const outcome = await refusal(status, data);
      return [outcome.kind, "message" in outcome && outcome.message];
    };
    expect(await message(423, { error: "A scene is being moved in this chapter.", retryAfter: 12 }))
      .toEqual(["refused", "Another change to “A” or “B” is still finishing. Try again in 12 seconds."]);
    expect(await message(409, { error: "?", code: "draft_waiting" }))
      .toEqual(["refused", "“A” or “B” has an AI draft waiting. Accept or discard it, then try again."]);
    expect(await message(409, { error: "?", code: "not_next" }))
      .toEqual(["stopped", "“B” isn't the next chapter any more, so nothing was joined. Check the chapter list, then try again."]);
    expect(await message(409, { error: "conflict", versions: { first: 2, next: 1 } }))
      .toEqual(["stopped", "“A” or “B” changed somewhere else, so nothing was joined. Look it over, then try again."]);
    expect(await message(413, { error: "The joined chapter would be too large (5 MB limit), so nothing was joined." }))
      .toEqual(["refused", "The joined chapter would be too large (5 MB limit), so nothing was joined."]);
    expect(await message(500, { error: "The second half is now in both chapters. Delete one copy." }))
      .toEqual(["stopped", "The second half is now in both chapters. Delete one copy."]);
  });
});

describe("what the dialogs show", () => {
  it("finds the cut in CRLF text from the editor's caret, and crops long lines to whole words", async () => {
    const long = Array.from({ length: 60 }, (_, i) => `word${i}`).join(" ");
    const plan = await planSplit(`One.\r\n\r\n${long}\r\n\r\nSee [[Mara|her]] go.\r\nLast.`, 8 + long.length, "A");
    expect(plan!.at).toBe(`One.\r\n\r\n${long}\r\n\r\n`.length);
    expect(plan!.before).toMatch(/^…word\d+ .* word59$/);
    expect(plan!.before.length).toBeLessThanOrEqual(161);
    expect(plan!.after).toBe("See her go.");
    expect(await planSplit("One.\n\nTwo.", 0, "A")).toBeNull();
  });

  it("warns that a card leaves the text only when both sides of the join have one", async () => {
    const card = (chapter_id: string, passage_index: number, title: string) => ({ chapter_id, passage_index, title, in_text: true }) as unknown as SceneMeta;
    const first = { id: "a", text: "One.\n\n***\n\nTwo." };
    const next = { id: "b", text: "# Low water\n\nThree." };
    const both = [card("a", 0, "First"), card("a", 1, "Kept"), card("b", 0, "Dropped")];
    expect(await planJoin(first, next, both)).toEqual({ hasBoth: true, heading: "Low water", merging: { kept: "Kept", dropped: "Dropped" } });
    expect((await planJoin(first, next, [both[0], both[2]])).merging).toBeNull();
    expect(await planJoin({ id: "a", text: " \n" }, next, both)).toMatchObject({ hasBoth: false, merging: null });
  });
});

describe("the chapter list afterwards", () => {
  const list = [chapter("a"), chapter("b", { position: 1 }), chapter("c", { position: 2 })];
  const ids = (chapters: ChapterMeta[]) => chapters.map((c) => [c.id, c.position, c.version]);

  it("puts the new chapter after the first, once", () => {
    const once = afterSplit(list, chapter("a", { version: 2 }), chapter("n"));
    expect(ids(once)).toEqual([["a", 0, 2], ["n", 1, 1], ["b", 2, 1], ["c", 3, 1]]);
    expect(ids(afterSplit(once, chapter("a", { version: 2 }), chapter("n")))).toEqual(ids(once));
  });

  it("takes the second chapter out after a join", () => {
    expect(ids(afterJoin(list, chapter("a", { version: 2 }), "b"))).toEqual([["a", 0, 2], ["c", 1, 1]]);
  });

  it("keeps a save made here since the server's list was read", () => {
    const merged = withNewerSaves([chapter("a", { title: "New title" }), chapter("n")], [chapter("a", { version: 3, word_count: 9 }), chapter("gone")]);
    expect(merged.map((c) => [c.id, c.title, c.version, c.word_count])).toEqual([["a", "New title", 3, 9], ["n", "N", 1, 1]]);
  });
});

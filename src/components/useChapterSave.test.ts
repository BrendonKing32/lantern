import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { history, redo, undo } from "@codemirror/commands";
import { EditorState, type Transaction, type TransactionSpec } from "@codemirror/state";
import type { ViewUpdate } from "@codemirror/view";
import { countWords } from "../../shared/wordcount";
import type { ChapterWithContent } from "../../shared/types";
import { ApiError } from "../api";
import { drafts } from "../local";
import { movedWords, movedWordsHistory } from "../movedWords";
import { openEditors } from "../sync";
import { useChapterSave } from "./useChapterSave";

const hooks = vi.hoisted(() => ({ slots: [] as any[], index: 0, effects: [] as (() => void)[] }));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useState(initial: unknown) {
      const i = hooks.index++;
      if (!(i in hooks.slots)) hooks.slots[i] = initial;
      return [hooks.slots[i], (value: any) => { hooks.slots[i] = typeof value === "function" ? value(hooks.slots[i]) : value; }];
    },
    useRef(initial: unknown) {
      const i = hooks.index++;
      return hooks.slots[i] ??= { current: initial };
    },
    useCallback(fn: unknown) {
      return hooks.slots[hooks.index++] ??= fn; // the hook's callbacks only read refs
    },
    useEffect(effect: () => void | (() => void), deps: unknown[]) {
      const i = hooks.index++;
      const previous = hooks.slots[i];
      if (previous && deps.every((dep, n) => Object.is(dep, previous.deps[n]))) return;
      hooks.effects.push(() => {
        previous?.cleanup?.();
        hooks.slots[i] = { deps, cleanup: effect() };
      });
    },
  };
});

const saveChapter = vi.hoisted(() => vi.fn());
const getChapter = vi.hoisted(() => vi.fn());
vi.mock("../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api")>();
  return { ...actual, api: { ...actual.api, saveChapter, getChapter } };
});

// The page's timers, run by hand.
let timers = new Map<number, () => void>();
let nextTimer = 1;
const runTimers = () => {
  const due = [...timers.values()];
  timers = new Map();
  for (const fn of due) fn();
};

// The server, crediting a day's words as the Worker does.
let server: ChapterWithContent;
let today: number;
const accept = async (_id: string, content: string, baseVersion: number, opts: { moved?: number; snapshot?: string } = {}) => {
  if (baseVersion !== server.version) throw new ApiError(409, "conflict", { version: server.version });
  const words = countWords(content);
  if (!opts.snapshot) today += words - server.word_count - (opts.moved ?? 0);
  server = { ...server, content, version: baseVersion + 1, word_count: words };
  return { version: server.version, word_count: words, updated_at: "now" };
};

// What ProjectView keeps: the chapter's live count and where the session started.
let session: { start?: number; live: number };
const sessionWords = () => session.live - session.start!;

const PASSAGE = "One two three. ";
const REST = "Four five.";
const setAside: TransactionSpec = { changes: { from: 0, to: PASSAGE.length }, effects: movedWords.of(-3) };
const putBack: TransactionSpec = { changes: { from: 0, insert: PASSAGE }, effects: movedWords.of(3) };

/** Open chapter `c` in an editor with the real save session and drafts. */
async function open() {
  hooks.slots = [];
  const view = { current: null };
  let state = "";
  const render = () => {
    hooks.index = 0;
    const result = useChapterSave({
      chapterId: "c", knownVersion: 0, view,
      onWords: (_id, words, initial, notWritten = 0) => {
        if (initial && session.start === undefined) session.start = words;
        session.start! += notWritten;
        session.live = words;
      },
      onSaved: () => {}, onStatus: (s) => { state = s; }, onCloseHistory: () => {}, refreshDraft: () => {},
    });
    for (const run of hooks.effects.splice(0)) run();
    return result;
  };
  render();
  await vi.waitFor(() => expect(render().initialDoc).not.toBeNull());
  // As on the page, a new `editorKey` means a new editor, without the old one's undo history.
  let key = -1;
  let editor: EditorState;
  const current = () => {
    const { editorKey, initialDoc } = render();
    if (editorKey !== key) {
      key = editorKey;
      editor = EditorState.create({ doc: initialDoc!, extensions: [history(), movedWordsHistory] });
    }
    return editor;
  };
  const dispatch = (tr: Transaction) => {
    editor = tr.state;
    render().handleChange(tr.state.doc.toString(), {
      changes: tr.changes, startState: tr.startState, state: tr.state, transactions: [tr],
    } as unknown as ViewUpdate);
  };
  return {
    render,
    status: () => state,
    edit: (spec: TransactionSpec) => dispatch(current().update(spec)),
    type: (insert: string) => dispatch(current().update({ changes: { from: current().doc.length, insert } })),
    undo: () => undo({ state: current(), dispatch }),
    redo: () => redo({ state: current(), dispatch }),
    save: async () => { runTimers(); await vi.waitFor(() => expect(state).toBe("saved")); },
    close: () => { for (const slot of hooks.slots) slot?.cleanup?.(); },
  };
}
const sent = () => saveChapter.mock.calls.map(([, content, baseVersion, opts]) => ({ content, baseVersion, moved: opts.moved }));

const indexedDB = new IDBFactory();
beforeEach(async () => {
  vi.stubGlobal("localStorage", { length: 0, key: () => null, getItem: () => null, removeItem: () => {} });
  vi.stubGlobal("indexedDB", indexedDB);
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  timers = new Map();
  vi.stubGlobal("window", {
    setTimeout: (fn: () => void) => { timers.set(nextTimer, fn); return nextTimer++; },
    clearTimeout: (id: number) => { timers.delete(id); },
    setInterval: () => 0, clearInterval: () => {}, addEventListener: () => {}, removeEventListener: () => {},
  });
  vi.stubGlobal("document", { visibilityState: "visible", addEventListener: () => {}, removeEventListener: () => {} });
  server = {
    id: "c", project_id: "p", title: "Chapter", synopsis: "", position: 0, word_count: 5, version: 1,
    updated_at: "", act_id: null, revision_status: "drafting", content: PASSAGE + REST,
  };
  today = 0;
  session = { live: 0 };
  saveChapter.mockReset().mockImplementation(accept);
  getChapter.mockReset().mockImplementation(async () => server);
  openEditors.clear();
  await drafts.clear("c");
});
afterEach(() => vi.unstubAllGlobals());

describe("holding a chapter for a split or a join", () => {
  it("saves what was typed, then saves nothing more until it's released", async () => {
    const c = await open();
    c.type(" Six.");
    const held = await c.render().hold();
    expect([held.text, held.version, held.unchanged()]).toEqual([`${PASSAGE}${REST} Six.`, 2, true]);
    expect(sent()).toHaveLength(1);

    c.type(" Seven.");
    expect(held.unchanged()).toBe(false);
    runTimers();
    await vi.waitFor(async () => expect(await drafts.read("c")).toMatchObject({ content: `${PASSAGE}${REST} Six. Seven.`, baseVersion: 2 }));
    expect(sent()).toHaveLength(1);

    held.release();
    runTimers();
    await vi.waitFor(() => expect(server.content).toBe(`${PASSAGE}${REST} Six. Seven.`));
  });

  it("keeps words typed meanwhile as a draft, and asks which version to keep when the chapter opens again", async () => {
    const c = await open();
    await c.render().hold();
    c.type(" Typed.");
    server = { ...server, content: PASSAGE, version: 2 }; // split
    c.close();
    runTimers();
    expect(saveChapter).not.toHaveBeenCalled();
    const again = await open();
    await vi.waitFor(() => expect(again.render().conflict).toMatchObject({ content: PASSAGE, version: 2 }));
    expect(again.render().text()).toBe(`${PASSAGE}${REST} Typed.`);
    expect(server.content).toBe(PASSAGE);
  });

  it("refuses while anything can't be saved, and leaves saving as it was", async () => {
    const c = await open();
    c.type(" Six.");
    saveChapter.mockRejectedValueOnce(new TypeError("offline"));
    await expect(c.render().hold()).rejects.toThrow("Your latest writing isn't saved yet. Try again once it says Saved.");
    await c.save();
    expect(server.content).toBe(`${PASSAGE}${REST} Six.`);
  });
});

describe("moved words in the save session", () => {
  it("saves ordinary writing without mentioning moved words", async () => {
    const c = await open();
    c.type(" Six.");
    await c.save();
    expect(sent()).toEqual([{ content: `${PASSAGE}${REST} Six.`, baseVersion: 1, moved: undefined }]);
    expect(JSON.stringify(saveChapter.mock.calls[0][3])).toBe('{"revised":1,"keepalive":false}');
    expect([today, sessionWords()]).toEqual([1, 1]);
  });

  it("credits only what was typed across a move, its undo and its redo, each saved apart", async () => {
    const c = await open();
    c.edit(setAside);
    c.type(" Six.");
    await c.save();
    expect([today, sessionWords()]).toEqual([1, 1]);
    c.undo(); // the typing
    c.undo(); // the move
    await c.save();
    expect(server.content).toBe(PASSAGE + REST);
    expect([today, sessionWords()]).toEqual([0, 0]);
    c.redo();
    await c.save();
    expect([today, sessionWords()]).toEqual([0, 0]);
    expect(sent().map((s) => s.moved)).toEqual([-3, 3, -3]);
    c.edit(putBack);
    await c.save();
    expect([today, sessionWords()]).toEqual([0, 0]);
    expect(await drafts.read("c")).toBeNull();
  });

  it("sends the same moved words again after a save that failed, and counts them once", async () => {
    saveChapter.mockRejectedValueOnce(new TypeError("offline"));
    const c = await open();
    c.edit(setAside);
    runTimers();
    await vi.waitFor(() => expect(c.status()).toBe("offline"));
    expect(await drafts.read("c")).toMatchObject({ content: REST, baseVersion: 1, revised: 0, moved: -3 });
    await c.save();
    expect(sent()).toEqual([1, 2].map(() => ({ content: REST, baseVersion: 1, moved: -3 })));
    expect([today, server.version]).toEqual([0, 2]);
  });

  it("keeps moves and typing made while a save is in flight for the next one", async () => {
    let finish!: () => void;
    const held = new Promise<void>((resolve) => { finish = resolve; });
    saveChapter.mockImplementationOnce(async (...args: Parameters<typeof accept>) => { await held; return accept(...args); });
    const c = await open();
    c.edit(setAside);
    runTimers();
    await vi.waitFor(() => expect(saveChapter).toHaveBeenCalledTimes(1));
    c.type(" Six seven.");
    c.edit({ changes: { from: 0, insert: "Zero nought. " }, effects: movedWords.of(2) });
    finish();
    await vi.waitFor(async () =>
      expect(await drafts.read("c")).toMatchObject({ content: "Zero nought. Four five. Six seven.", baseVersion: 2, revised: 2, moved: 2 }));
    await c.save();
    expect(sent()).toEqual([
      { content: REST, baseVersion: 1, moved: -3 },
      { content: "Zero nought. Four five. Six seven.", baseVersion: 2, moved: 2 },
    ]);
    expect([today, sessionWords()]).toEqual([2, 2]);
    expect(await drafts.read("c")).toBeNull();
  });

  it("splits a move too large for one save, and still adds nothing to the day", async () => {
    const large = Array.from({ length: 60_000 }, () => "w").join(" ");
    server = { ...server, content: `${large} ${REST}`, word_count: 60_002 };
    const c = await open();
    c.edit({ changes: { from: 0, to: large.length + 1 }, effects: movedWords.of(-60_000) });
    runTimers();
    await vi.waitFor(() => { runTimers(); expect(c.status()).toBe("saved"); });
    expect(sent().map((s) => s.moved)).toEqual([-50_000, -10_000]);
    expect([today, server.content]).toEqual([0, REST]);
  });

  it("recovers moved words from the draft, on a new page or back in the same session", async () => {
    saveChapter.mockRejectedValue(new TypeError("offline"));
    const c = await open();
    c.edit(setAside);
    runTimers();
    await vi.waitFor(() => expect(c.status()).toBe("offline"));
    c.close();
    await vi.waitFor(() => expect(saveChapter).toHaveBeenCalledTimes(2));

    const same = await open();
    expect(sessionWords()).toBe(0);
    same.close();
    await vi.waitFor(() => expect(saveChapter).toHaveBeenCalledTimes(3));

    session = { live: 0 };
    saveChapter.mockImplementation(accept);
    const fresh = await open();
    fresh.type(" Six.");
    await fresh.save();
    expect([today, sessionWords(), server.content]).toEqual([1, 1, `${REST} Six.`]);
  });

  it("drops unsaved moves with the text they were in when the other version is chosen", async () => {
    const c = await open();
    server = { ...server, version: 2 }; // saved on another device
    c.edit(setAside);
    runTimers();
    await vi.waitFor(() => expect(c.render().conflict).not.toBeNull());
    c.render().useTheirs();
    expect(sessionWords()).toBe(0);
    c.type(" Six.");
    await c.save();
    expect(sent().at(-1)).toMatchObject({ baseVersion: 2, moved: undefined });
    expect(today).toBe(1);
  });

  it("clears moved words when the writer keeps their version, and when an earlier one is restored", async () => {
    const c = await open();
    server = { ...server, version: 2 };
    c.edit(setAside);
    runTimers();
    await vi.waitFor(() => expect(c.render().conflict).not.toBeNull());
    c.render().keepMine();
    await c.save();
    c.edit(putBack);
    await c.render().restore("Restored.");
    await vi.waitFor(() => expect(c.status()).toBe("saved"));
    expect(saveChapter.mock.calls.slice(1).map(([, content, , o]) => [content, o.snapshot, o.moved]))
      .toEqual([[REST, "conflict", undefined], ["Restored.", "restore", undefined]]);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LetterMeta, LetterWithContent } from "../../shared/types";
import { api, ApiError } from "../api";
import { LetterDocument } from "./LetterEditor";

// The editor is driven by calling the component as a function with React's
// hooks replaced, as NotesPanel.test.tsx does: child components (CodeMirror,
// HistoryPanel) stay elements whose props can be read and called.
const hooks = vi.hoisted(() => ({ slots: [] as any[], index: 0, effects: [] as (() => void)[], dirty: false }));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const memo = (factory: () => unknown, deps: unknown[]) => {
    const i = hooks.index++;
    const previous = hooks.slots[i];
    if (previous && deps.every((dep, n) => Object.is(dep, previous.deps[n]))) return previous.value;
    hooks.slots[i] = { deps, value: factory() };
    return hooks.slots[i].value;
  };
  return {
    ...actual,
    useState(initial: unknown) {
      const i = hooks.index++;
      if (!(i in hooks.slots)) hooks.slots[i] = typeof initial === "function" ? (initial as () => unknown)() : initial;
      return [hooks.slots[i], (value: any) => {
        const next = typeof value === "function" ? value(hooks.slots[i]) : value;
        if (!Object.is(next, hooks.slots[i])) hooks.dirty = true;
        hooks.slots[i] = next;
      }];
    },
    useRef(initial: unknown) {
      const i = hooks.index++;
      return hooks.slots[i] ??= { current: initial };
    },
    useMemo: memo,
    useCallback: (callback: unknown, deps: unknown[]) => memo(() => callback, deps),
    useEffect(effect: () => void | (() => void), deps: unknown[]) {
      const i = hooks.index++;
      const previous = hooks.slots[i];
      if (previous && deps.every((dep, n) => Object.is(dep, previous.deps[n]))) return;
      hooks.slots[i] = { deps, cleanup: previous?.cleanup };
      hooks.effects.push(() => {
        hooks.slots[i].cleanup?.();
        hooks.slots[i].cleanup = effect();
      });
    },
  };
});

const cached = vi.hoisted(() => new Map<string, unknown>());
vi.mock("../local", () => ({
  cache: {
    letter: async (id: string) => cached.get(`letter:${id}`) ?? null,
    setLetter: async (letter: { id: string }) => { cached.set(`letter:${letter.id}`, letter); },
  },
}));
vi.mock("../sync", async () => {
  const { ApiError: Err } = await import("../api");
  return { isNetworkError: (e: unknown) => !(e instanceof Err) };
});
vi.mock("../grammar", () => ({ grammar: () => [], recheckGrammar: () => {} }));
vi.mock("../grammarLists", () => ({ onGrammarListsChange: () => () => {} }));
vi.mock("../editorSetup", () => ({ basicSetup: {}, proseExtensions: [] }));
vi.mock("@codemirror/view", () => ({
  EditorView: {
    contentAttributes: { of: (attributes: unknown) => ({ attributes }) },
    editable: { of: (editable: boolean) => ({ editable }) },
  },
}));
vi.mock("@uiw/react-codemirror", () => ({ default: function CodeMirror() { return null; } }));

const letterMeta: LetterMeta = {
  id: "l", project_id: "p", kind: "synopsis", name: "One-page synopsis", word_count: 0, version: 3, position: 0,
  created_at: "", updated_at: "",
};
const draftKey = "lantern:letter-draft:l";

function elements(node: any): any[] {
  if (!node || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap(elements);
  return [node, ...elements(node.props?.children)];
}
function text(node: any): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(text).join("");
  return text(node.props?.children);
}

describe("LetterEditor", () => {
  let tree: any;
  let offline: boolean;
  let letter: LetterMeta;
  let server: LetterWithContent;
  let storage: Map<string, string>;
  let storageBlocked: boolean;
  let timers: (() => void)[];
  let listeners: Record<string, () => void>;
  let online: boolean;
  let clipboard: { write: ReturnType<typeof vi.fn>; writeText: ReturnType<typeof vi.fn> };

  const render = () => {
    hooks.index = 0;
    hooks.dirty = false;
    tree = LetterDocument({
      letter, projectTitle: "Book", entries: [], grammarOn: false, dialect: "american", offline, onMeta: () => {},
    });
    for (const effect of hooks.effects.splice(0)) effect();
  };
  const settle = () => {
    for (let i = 0; i < 20; i++) { render(); if (!hooks.dirty && !hooks.effects.length) break; }
  };
  /** Let pending promises (API calls, the cache) finish, re-rendering as state changes. */
  const flush = async () => {
    for (let i = 0; i < 10; i++) { await Promise.resolve(); settle(); }
  };
  const runTimers = async () => {
    const due = timers.splice(0);
    for (const run of due) run();
    await flush();
  };
  const editor = () => elements(tree).find((element) => element.type?.name === "CodeMirror");
  const editable = () => editor().props.extensions.find((extension: any) => "editable" in extension).editable;
  const button = (label: string) => elements(tree).find((element) => element.type === "button" && text(element) === label);
  const status = () => text(elements(tree).find((element) => element.props?.className === "letter-save-state"));
  const counts = () => text(elements(tree).find((element) => element.props?.className === "letter-count"));
  const notices = () => elements(tree).filter((element) => element.props?.role === "alert").map(text).join(" ");
  const type = async (value: string) => { editor().props.onChange(value); await flush(); };
  const open = async () => { settle(); await flush(); };

  beforeEach(() => {
    hooks.slots = []; hooks.effects = []; hooks.dirty = false;
    cached.clear();
    offline = false;
    online = true;
    letter = letterMeta;
    server = { ...letterMeta, content: "The saved synopsis." };
    storage = new Map();
    storageBlocked = false;
    timers = [];
    listeners = {};
    clipboard = { write: vi.fn(async () => {}), writeText: vi.fn(async () => {}) };
    const guard = () => { if (storageBlocked) throw new DOMException("blocked", "SecurityError"); };
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => { guard(); return storage.get(key) ?? null; },
      setItem: (key: string, value: string) => { guard(); storage.set(key, value); },
      removeItem: (key: string) => { guard(); storage.delete(key); },
    });
    vi.stubGlobal("navigator", {
      get onLine() { return online; },
      clipboard,
    });
    vi.stubGlobal("window", {
      setTimeout: (run: () => void) => { timers.push(run); return timers.length; },
      clearTimeout: () => { timers = []; },
      addEventListener: (name: string, listener: () => void) => { listeners[name] = listener; },
      removeEventListener: () => {},
    });
    vi.spyOn(api, "letter").mockImplementation(async () => ({ ...server }));
  });
  afterEach(() => {
    for (const slot of hooks.slots) slot?.cleanup?.();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe("word and page counts", () => {
    it.each([
      [0, "0 words · about 0 pages"],
      [500, "500 words · about 1 page"],
      [1001, "1,001 words · about 3 pages"],
    ])("counts %i words of a synopsis at 500 words a page", async (words, expected) => {
      server = { ...server, content: Array.from({ length: words }, () => "word").join(" ") };
      await open();
      expect(counts()).toContain(expected);
    });

    it("shows no page count for a query letter", async () => {
      letter = { ...letterMeta, kind: "query" };
      server = { ...server, kind: "query", content: "Dear agent, this is my book." };
      await open();
      expect(counts()).toContain("6 words");
      expect(counts()).not.toContain("page");
    });
  });

  it("writes the draft to this device before anything is sent, then saves after a pause", async () => {
    let finish!: () => void;
    const save = vi.spyOn(api, "saveLetter").mockImplementation(() => new Promise((resolve) => {
      finish = () => resolve({ version: 4, word_count: 2, updated_at: "now" });
    }));
    await open();

    await type("New synopsis.");
    expect(JSON.parse(storage.get(draftKey)!)).toMatchObject({ content: "New synopsis.", base_version: 3 });
    expect(save).not.toHaveBeenCalled();
    expect(status()).toBe("Writing");

    await runTimers();
    expect(save).toHaveBeenCalledWith("l", "New synopsis.", 3);
    expect(status()).toBe("Saving");
    expect(storage.has(draftKey)).toBe(true);

    finish();
    await flush();
    expect(status()).toBe("Saved");
    expect(storage.has(draftKey)).toBe(false);
  });

  it("reopens with the unsaved draft from this device and sends it", async () => {
    storage.set(draftKey, JSON.stringify({ content: "Written on the train.", base_version: 3, saved_at: 1 }));
    const save = vi.spyOn(api, "saveLetter").mockResolvedValue({ version: 4, word_count: 4, updated_at: "now" });
    await open();
    expect(editor().props.value).toBe("Written on the train.");
    await runTimers();
    expect(save).toHaveBeenCalledWith("l", "Written on the train.", 3);
  });

  describe("offline", () => {
    it("keeps edits on the device while offline and sends them when the connection returns", async () => {
      const save = vi.spyOn(api, "saveLetter").mockResolvedValue({ version: 4, word_count: 1, updated_at: "now" });
      offline = true;
      await open();

      await type("Offline edit.");
      expect(status()).toBe("Not saved yet: offline");
      expect(JSON.parse(storage.get(draftKey)!)).toMatchObject({ content: "Offline edit." });
      await runTimers();
      expect(save).not.toHaveBeenCalled();

      offline = false;
      await flush();
      expect(save).toHaveBeenCalledWith("l", "Offline edit.", 3);
      expect(status()).toBe("Saved");
    });

    it("sends a waiting draft when the browser reports it is back online", async () => {
      const save = vi.spyOn(api, "saveLetter").mockResolvedValue({ version: 4, word_count: 1, updated_at: "now" });
      online = false;
      await open();
      await type("Edited in a tunnel.");
      expect(status()).toBe("Not saved yet: offline");

      online = true;
      listeners.online();
      await flush();
      expect(save).toHaveBeenCalledWith("l", "Edited in a tunnel.", 3);
    });

    it("opens the copy cached on this device when the letter can't be fetched", async () => {
      cached.set("letter:l", { ...server, content: "Cached synopsis." });
      vi.spyOn(api, "letter").mockRejectedValue(new TypeError("Failed to fetch"));
      await open();
      expect(editor().props.value).toBe("Cached synopsis.");
    });
  });

  describe("conflicts", () => {
    const conflicted = async () => {
      const save = vi.spyOn(api, "saveLetter").mockRejectedValueOnce(
        new ApiError(409, "conflict", { version: 5, content: "Their version." }),
      );
      await open();
      await type("My version.");
      await runTimers();
      return save;
    };

    it("stops and asks which version to use, with editing paused", async () => {
      await conflicted();
      expect(status()).toBe("Choose a version");
      expect(button("Keep this device's version")).toBeTruthy();
      expect(button("Use the other version")).toBeTruthy();
      expect(editable()).toBe(false);
    });

    it("keeps this device's version by saving it over the other as a conflict copy", async () => {
      const save = await conflicted();
      save.mockResolvedValueOnce({ version: 6, word_count: 2, updated_at: "now" });
      button("Keep this device's version").props.onClick();
      await flush();
      expect(save).toHaveBeenLastCalledWith("l", "My version.", 5, "conflict");
      expect(button("Keep this device's version")).toBeUndefined();
      expect(status()).toBe("Saved");
      expect(editable()).toBe(true);
    });

    it("uses the other version without saving, and drops this device's draft", async () => {
      const save = await conflicted();
      const calls = save.mock.calls.length;
      button("Use the other version").props.onClick();
      await flush();
      expect(editor().props.value).toBe("Their version.");
      expect(save.mock.calls.length).toBe(calls);
      expect(storage.has(draftKey)).toBe(false);
      expect(status()).toBe("Saved");
    });
  });

  describe("blocked storage", () => {
    it("opens read-only with an explanation when this browser won't keep drafts", async () => {
      storageBlocked = true;
      await open();
      expect(editable()).toBe(false);
      expect(notices()).toContain("This browser won't keep unsaved writing on this device");
    });

    it("stops and sends nothing when a draft can't be kept", async () => {
      const save = vi.spyOn(api, "saveLetter");
      await open();
      storageBlocked = true;
      await type("Can't be kept.");
      await runTimers();
      expect(save).not.toHaveBeenCalled();
      expect(status()).toBe("Not saved");
      expect(editable()).toBe(false);
    });
  });

  describe("Copy", () => {
    it("puts rich text and plain text on the clipboard", async () => {
      vi.stubGlobal("ClipboardItem", class { constructor(public items: Record<string, Blob>) {} });
      server = { ...server, content: "A *quiet* book." };
      await open();
      button("Copy").props.onClick();
      await flush();
      const [[items]] = clipboard.write.mock.calls as [[{ items: Record<string, Blob> }[]]];
      expect(await items[0].items["text/html"].text()).toBe("<p>A <em>quiet</em> book.</p>");
      expect(await items[0].items["text/plain"].text()).toBe("A quiet book.");
      expect(status()).toBe("Copied");
    });

    it("falls back to plain text where rich clipboard items aren't available", async () => {
      server = { ...server, content: "A **bold** claim." };
      await open();
      button("Copy").props.onClick();
      await flush();
      expect(clipboard.write).not.toHaveBeenCalled();
      expect(clipboard.writeText).toHaveBeenCalledWith("A bold claim.");
    });
  });
});

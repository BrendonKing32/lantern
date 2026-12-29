import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChapterMeta, PlanMatch, SaveResult } from "../../shared/types";

const hooks = vi.hoisted(() => ({ slots: [] as any[], index: 0, dirty: false }));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useState(initial: unknown) {
      const i = hooks.index++;
      if (!(i in hooks.slots)) hooks.slots[i] = typeof initial === "function" ? (initial as () => unknown)() : initial;
      return [hooks.slots[i], (value: any) => {
        hooks.slots[i] = typeof value === "function" ? value(hooks.slots[i]) : value;
        hooks.dirty = true;
      }];
    },
    useRef: (current: unknown) => ({ current }),
    useEffect: () => {},
  };
});

const store = vi.hoisted(() => ({ saved: new Map<string, { content: string; version: number }>() }));
vi.mock("../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api")>();
  return {
    ...actual,
    api: {
      searchPlan: vi.fn(async () => ({ results: [], more: [] })),
      getChapter: vi.fn(async (id: string) => ({ id, ...store.saved.get(id)! })),
      saveChapter: vi.fn(async (id: string, content: string, baseVersion: number) => {
        store.saved.set(id, { content, version: baseVersion + 1 });
        return { version: baseVersion + 1, word_count: 0, updated_at: "now" };
      }),
    },
  };
});
vi.mock("../local", () => ({
  drafts: { read: vi.fn(async () => undefined), clearIf: vi.fn(async () => {}) },
}));
vi.mock("../sync", () => ({
  chapterText: vi.fn(async (id: string) => store.saved.get(id)?.content ?? null),
  rememberSaved: vi.fn(async () => {}),
  isNetworkError: (e: unknown) => e instanceof TypeError,
}));

import { api } from "../api";
import { SearchPanel } from "./SearchPanel";
import { PLAN_NEEDS_CONNECTION, useBookSearch } from "./useBookSearch";

const chapter: ChapterMeta = {
  id: "one", project_id: "book", title: "First", synopsis: "", position: 0, word_count: 0, version: 1,
  updated_at: "", act_id: null, revision_status: "drafting",
};
const text = [
  "The lamp in the hall had gone out.",
  "She lit a second lamp on the stairs.",
  "At dawn the brass lamp in the attic still burned.",
].join("\n");

function elements(node: any): any[] {
  if (!node || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap(elements);
  if (typeof node.type === "function") return elements(node.type(node.props));
  return [node, ...elements(node.props?.children)];
}
const textOf = (node: any): string =>
  typeof node === "string" || typeof node === "number" ? String(node)
    : Array.isArray(node) ? node.map(textOf).join("")
      : node?.props ? textOf(node.props.children) : "";

describe("SearchPanel", () => {
  let tree: any;
  let onOpen: ReturnType<typeof vi.fn<(chapterId: string, quote: string, occurrence: number) => void>>;
  let onReplaced: ReturnType<typeof vi.fn<(chapterId: string, result: SaveResult, content: string) => void>>;
  let onOpenResult: ReturnType<typeof vi.fn<(result: PlanMatch, term: string) => void>>;
  let offline: boolean;
  let refresh: number;
  let showing: boolean;
  const render = () => {
    hooks.index = 0;
    hooks.dirty = false;
    // The novel view keeps the search; the panel's own state goes when the writer leaves.
    const search = useBookSearch({ projectId: "book", chapters: [chapter], currentChapter: null, offline, refresh });
    if (hooks.dirty) return void render();
    if (!showing) return void (hooks.slots.length = hooks.index);
    tree = SearchPanel({ search, chapters: [chapter], currentChapter: null, refresh, onOpen, onOpenResult, onReplaced });
  };
  const settle = async () => {
    for (let i = 0; i < 20; i++) { await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); render(); }
  };
  const all = () => elements(tree);
  const results = () => all().filter((el) => el.props?.className === "search-result");
  const statuses = () => all().filter((el) => el.props?.className === "search-status").map(textOf);
  const button = (label: string) => all().find((el) => el.type === "button" && textOf(el) === label);
  const forms = () => all().filter((el) => el.type === "form");
  const input = (label: string) => all().find((el) => el.type === "label" && textOf(el).startsWith(label))
    ?.props.children.find((child: any) => child?.type === "input");

  const searchFor = async (term: string) => {
    input("Find a word or phrase").props.onChange({ target: { value: term } });
    render();
    forms()[0].props.onSubmit({ preventDefault() {} });
    await settle();
  };

  beforeEach(() => {
    hooks.slots = []; hooks.dirty = false; offline = false; refresh = 0; showing = true;
    const kept = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v) });
    onOpenResult = vi.fn();
    store.saved = new Map([["one", { content: text, version: 1 }]]);
    onOpen = vi.fn();
    onReplaced = vi.fn();
    render();
  });
  afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals(); });

  it("opens the second result with that match's own stretch of text", async () => {
    await searchFor("lamp");
    expect(results()).toHaveLength(3);
    results()[1].props.onClick();
    expect(onOpen).toHaveBeenCalledWith("one", "She lit a second lamp on the stairs.", 0);
  });

  it("opens the second of three identical lines with its copy number", async () => {
    store.saved.set("one", { content: '"No."\nShe turned away.\n"No."\nHe followed.\n"No."', version: 1 });
    await searchFor("No.");
    expect(results()).toHaveLength(3);
    results()[1].props.onClick();
    expect(onOpen).toHaveBeenCalledWith("one", '"No."', 1);
  });

  it("clears the results after Replace all succeeds", async () => {
    await searchFor("lamp");
    expect(results()).toHaveLength(3);
    input("Replace with").props.onChange({ target: { value: "candle" } });
    render();
    forms()[1].props.onSubmit({ preventDefault() {} });
    await settle();
    button("Replace all").props.onClick();
    await settle();
    expect(api.saveChapter).toHaveBeenCalledOnce();
    expect(results()).toHaveLength(0);
    expect(statuses()[0]).toBe("Search again to see the changed text.");
    expect(statuses().at(-1)).toContain("Replaced 3 matches in 1 chapter.");
  });

  it("keeps the results when Replace all fails or is cancelled", async () => {
    await searchFor("lamp");
    input("Replace with").props.onChange({ target: { value: "candle" } });
    render();
    forms()[1].props.onSubmit({ preventDefault() {} });
    await settle();
    button("Cancel").props.onClick();
    render();
    expect(results()).toHaveLength(3);

    forms()[1].props.onSubmit({ preventDefault() {} });
    await settle();
    store.saved.set("one", { content: `${text}\nAnother lamp.`, version: 2 });
    button("Replace all").props.onClick();
    await settle();
    expect(api.saveChapter).not.toHaveBeenCalled();
    expect(statuses().at(-1)).toContain("changed elsewhere");
    expect(results()).toHaveLength(3);
    expect(statuses()[0]).toBe("3 matches.");
  });

  const found = (over: Partial<PlanMatch>): PlanMatch =>
    ({ kind: "scene", id: "s1", title: "The hall", field: "summary", excerpt: "The Lamp goes out.", matches: 1, chapter_id: null, done: false, ...over });
  const headings = () => all().filter((el) => el.type === "h3").map(textOf);
  const tick = (label: string, checked: boolean) => {
    input(label).props.onChange({ target: { checked } });
    render();
  };

  it("shows chapters and everything else in groups, and names the groups with nothing in them", async () => {
    vi.mocked(api.searchPlan).mockResolvedValueOnce({
      results: [found({}), found({ kind: "feedback", id: "f1", title: "First", field: "body", done: true, matches: 4 })], more: ["scene"],
    });
    await searchFor("lamp");
    expect(statuses()[0]).toBe("3 matches in chapters and 2+ other results.");
    expect(headings().slice(0, 3)).toEqual(["Chapters (3)", "Scene cards (1+)", "Notes (1)"]);
    expect(statuses()[1]).toBe("Nothing in Synopses, Story Guide, Threads, Cuts, Letters or To-do.");
    expect(results().slice(3).map(textOf)).toEqual([
      "The hallThe Lamp goes out.in its summary", "FirstThe Lamp goes out.in feedback on the whole chapter · resolved · 4 matches",
    ]);
    expect(all().filter((el) => el.type === "mark").map(textOf)).toContain("Lamp");
    results()[3].props.onClick();
    expect(onOpenResult).toHaveBeenCalledWith(found({}), "lamp");
  });

  it("shows what one half found when the other fails", async () => {
    vi.mocked(api.searchPlan).mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await searchFor("lamp");
    expect(results()).toHaveLength(3);
    expect(all().filter((el) => el.props?.role === "alert").map(textOf)).toEqual([PLAN_NEEDS_CONNECTION]);

    store.saved.clear();
    vi.mocked(api.searchPlan).mockResolvedValueOnce({ results: [found({})], more: [] });
    await searchFor("lamp");
    expect(results()).toHaveLength(1);
    expect(all().filter((el) => el.props?.role === "alert").map(textOf)).toEqual(["Couldn't load “First” for searching."]);
  });

  it("searches the chapters alone offline", async () => {
    offline = true;
    await searchFor("lamp");
    expect(api.searchPlan).not.toHaveBeenCalled();
    expect(statuses()[0]).toBe("3 matches.");
    expect(all().filter((el) => el.props?.role === "alert").map(textOf)).toEqual([PLAN_NEEDS_CONNECTION]);
  });

  it("keeps the choice of groups, and searches one turned on later", async () => {
    button("Chapters only").props.onClick();
    render();
    await searchFor("lamp");
    expect(api.searchPlan).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem("lantern:search-groups-off")!)).toHaveLength(8);
    vi.mocked(api.searchPlan).mockResolvedValueOnce({ results: [found({}), found({ kind: "cut", id: "c1", field: "body" })], more: [] });
    tick("Cuts", true);
    await settle();
    expect(headings().slice(0, 2)).toEqual(["Chapters (3)", "Cuts (1)"]);
    tick("Scene cards", true);
    expect(api.searchPlan).toHaveBeenCalledOnce();
    expect(headings()).toContain("Scene cards (1)");
  });

  it("keeps the results while the writer is away, even if they arrive then", async () => {
    let answer = (_: any) => {};
    vi.mocked(api.searchPlan).mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    await searchFor("lamp");
    expect(statuses()[0]).toBe("Searching…");
    showing = false;
    render();
    answer({ results: [found({})], more: [] });
    await settle();
    showing = true;
    render();
    expect(input("Find a word or phrase").props.value).toBe("lamp");
    expect(results()).toHaveLength(4);
  });

  it("drops the results, and any on their way, when chapters are split or joined", async () => {
    let answer = (_: any) => {};
    vi.mocked(api.searchPlan).mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    await searchFor("lamp");
    refresh = 1;
    render();
    answer({ results: [found({})], more: [] });
    await settle();
    expect(results()).toHaveLength(0);
    expect(statuses()[0]).toBe("The chapters have changed. Search again.");
  });

  it("leaves what else was found when the chapters' text is replaced", async () => {
    vi.mocked(api.searchPlan).mockResolvedValueOnce({ results: [found({})], more: [] });
    await searchFor("lamp");
    input("Replace with").props.onChange({ target: { value: "candle" } });
    render();
    forms()[1].props.onSubmit({ preventDefault() {} });
    await settle();
    button("Replace all").props.onClick();
    await settle();
    expect(results().map(textOf)).toEqual(["The hallThe Lamp goes out.in its summary"]);
  });
});

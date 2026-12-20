import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChapterMeta, SaveResult } from "../../shared/types";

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
  };
});

const store = vi.hoisted(() => ({ saved: new Map<string, { content: string; version: number }>() }));
vi.mock("../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api")>();
  return {
    ...actual,
    api: {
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
}));

import { api } from "../api";
import { SearchPanel } from "./SearchPanel";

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
  const render = () => {
    hooks.index = 0;
    hooks.dirty = false;
    tree = SearchPanel({ chapters: [chapter], currentChapter: null, onOpen, onReplaced });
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
    hooks.slots = []; hooks.dirty = false;
    store.saved = new Map([["one", { content: text, version: 1 }]]);
    onOpen = vi.fn();
    onReplaced = vi.fn();
    render();
  });
  afterEach(() => { vi.clearAllMocks(); });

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
    expect(statuses()[1]).toContain("Replaced 3 matches in 1 chapter.");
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
    expect(statuses()[1]).toContain("changed elsewhere");
    expect(results()).toHaveLength(3);
    expect(statuses()[0]).toBe("3 matches.");
  });
});

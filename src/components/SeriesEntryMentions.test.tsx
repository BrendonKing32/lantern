import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SeriesEntry, SeriesEntryMentions as Page } from "../../shared/types";

// A series entry's Mentioned in, on the series guide page and inside a novel
// (docs/design/series-mentions-in-novel.md), with the API mocked.

const hooks = vi.hoisted(() => ({ slots: [] as any[], index: 0, effects: [] as (() => void)[], dirty: false }));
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
    useRef(initial: unknown) {
      const i = hooks.index++;
      return hooks.slots[i] ??= { current: initial };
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

const page = vi.hoisted(() => ({ value: null as Page | null }));
vi.mock("../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api")>();
  return { ...actual, api: { seriesEntryMentions: vi.fn(async () => page.value!) } };
});

import { api } from "../api";
import { SeriesEntryMentions, type CurrentNovel } from "./SeriesEntryMentions";

const entry: SeriesEntry = {
  id: "ash", series_id: "s", kind: "character", name: "Ash", aliases: [], body: "", born: "", created_at: "", updated_at: "",
} as SeriesEntry;

const books: Page["books"] = [
  { id: "first", title: "First", book: 1, archived: false },
  { id: "second", title: "Second", book: 2, archived: false },
  { id: "third", title: "Third", book: 3, archived: false },
];

function elements(node: any): any[] {
  if (!node || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap(elements);
  return [node, ...elements(node.props?.children)];
}
const textOf = (node: any): string =>
  typeof node === "string" || typeof node === "number" ? String(node)
    : Array.isArray(node) ? node.map(textOf).join("")
      : node?.props ? textOf(node.props.children) : "";

describe("SeriesEntryMentions", () => {
  let tree: any;
  let current: CurrentNovel | undefined;
  const render = () => {
    hooks.index = 0;
    hooks.dirty = false;
    tree = SeriesEntryMentions({ entry, offline: false, current });
    for (const effect of hooks.effects.splice(0)) effect();
  };
  const settle = async () => {
    for (let i = 0; i < 20; i++) { await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); render(); }
  };
  const all = () => elements(tree);
  const group = (name: string) => all().find((el) => el.props?.role === "group" && el.props["aria-label"] === name);
  const mentions = (g: any) => elements(g).filter((el) => el.props?.className === "mention");
  const notes = () => all().filter((el) => el.type === "p").map(textOf);

  beforeEach(() => {
    vi.stubGlobal("navigator", { onLine: true });
    hooks.slots = []; hooks.effects = []; hooks.dirty = false;
    current = undefined;
    page.value = {
      books, archived_left_out: 0, chapters: 3, searched: 3,
      hidden: [
        { project_id: "second", names: [{ name: "Ash", by: "Ash" }] },
        { project_id: "third", names: [{ name: "Ash", by: "Ash" }] },
      ],
      mentions: [
        { project_id: "first", chapter_id: "f1", chapter_title: "Opening", chapter: 1, links: 1, plain: 0 },
        { project_id: "second", chapter_id: "s1", chapter_title: "Harbour", chapter: 1, links: 0, plain: 1 },
      ],
      next_cursor: null,
    };
  });
  afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals(); });

  it("on the series guide page, links every chapter and names each novel whose entry takes over a name", async () => {
    render();
    await settle();
    expect(api.seriesEntryMentions).toHaveBeenCalledWith("ash", { archived: false, cursor: undefined });
    for (const [name, id] of [["Book 1: First", "f1"], ["Book 2: Second", "s1"]]) {
      const [link] = mentions(group(name));
      expect(link.type).toBe("a");
      expect(link.props.href).toMatch(new RegExp(`/${id}$`));
    }
    expect(textOf(tree)).not.toContain("(this novel)");
    expect(notes().filter((n) => n.includes("links to that novel's own entry"))).toHaveLength(2);
  });

  it("inside a novel, marks it, opens its chapters in place and leaves out its own takeover line", async () => {
    const onOpenChapter = vi.fn();
    current = { projectId: "second", archived: false, onOpenChapter };
    render();
    await settle();

    expect(textOf(group("Book 2: Second"))).toContain("(this novel)");
    expect(textOf(group("Book 1: First"))).not.toContain("(this novel)");
    const [own] = mentions(group("Book 2: Second"));
    expect(own.type).toBe("button");
    own.props.onClick();
    expect(onOpenChapter).toHaveBeenCalledWith("s1");
    const [other] = mentions(group("Book 1: First"));
    expect(other.type).toBe("a");

    const takeovers = notes().filter((n) => n.includes("links to that novel's own entry"));
    expect(takeovers).toHaveLength(1);
    expect(takeovers[0]).toContain("Book 3");
  });

  it("in an archived novel, includes archived novels from the start", async () => {
    current = { projectId: "second", archived: true, onOpenChapter: vi.fn() };
    render();
    await settle();
    expect(api.seriesEntryMentions).toHaveBeenCalledWith("ash", { archived: true, cursor: undefined });
    const box = all().find((el) => el.type === "input" && el.props.type === "checkbox");
    expect(box.props.checked).toBe(true);
  });
});

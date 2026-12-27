import { beforeEach, describe, expect, it, vi } from "vitest";
import { useDeskPanel, type DeskPanel } from "./useDeskPanel";
import { usePanelRequest } from "./usePanelRequest";
import type { View } from "./views";

const hooks = vi.hoisted(() => ({
  slots: [] as any[],
  index: 0,
  effects: [] as (() => void)[],
  dirty: false,
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useState(initial: unknown) {
      const index = hooks.index++;
      if (!(index in hooks.slots)) hooks.slots[index] = typeof initial === "function" ? (initial as () => unknown)() : initial;
      return [hooks.slots[index], (value: any) => {
        hooks.slots[index] = typeof value === "function" ? value(hooks.slots[index]) : value;
        hooks.dirty = true;
      }];
    },
    useRef(initial: unknown) {
      const index = hooks.index++;
      return hooks.slots[index] ??= { current: initial };
    },
    useEffect(effect: () => void, deps: unknown[]) {
      const index = hooks.index++;
      const previous = hooks.slots[index];
      if (previous && deps.every((dep, i) => Object.is(dep, previous[i]))) return;
      hooks.effects.push(() => {
        hooks.slots[index] = deps;
        effect();
      });
    },
    useCallback(callback: unknown) {
      hooks.index++;
      return callback;
    },
  };
});

type Open = NonNullable<DeskPanel>;
const history: Open = { kind: "history" };
const notes: Open = { kind: "notes" };
const check: Open = { kind: "check" };
const link: Open = { kind: "link", name: "Ash" };
const scene: Open = { kind: "scene", id: "s1" };
const all = [history, notes, check, link, scene];

describe("the desk's side panel", () => {
  /** What the novel view knows: its view, the chapter in the address and the one open. */
  let at: { view: View; route: string; selected: string };
  let desk: ReturnType<typeof useDeskPanel>;
  let requestPanel: ReturnType<typeof usePanelRequest>;

  // The two hooks in the order ProjectView calls them.
  const render = (changes: Partial<typeof at> = {}) => {
    at = { ...at, ...changes };
    do {
      hooks.index = 0;
      hooks.dirty = false;
      desk = useDeskPanel(at.selected);
      requestPanel = usePanelRequest(at.view, at.route, at.selected, (kind) => desk.openPanel({ kind }));
      for (const effect of hooks.effects.splice(0)) effect();
    } while (hooks.dirty);
  };
  const open = (panel: Open) => {
    desk.openPanel(panel);
    render();
  };
  const openChapter = (id: string) => render({ route: id, selected: id });

  beforeEach(() => {
    hooks.slots = [];
    hooks.effects = [];
    at = { view: "write", route: "c1", selected: "c1" };
    render();
  });

  it("starts with nothing open", () => {
    expect(desk.panel).toBeNull();
  });

  describe.each(all)("with $kind open", (first) => {
    it.each(all.filter((panel) => panel !== first))("opening $kind replaces it", (next) => {
      open(first);
      expect(desk.panel).toEqual(first);
      open(next);
      expect(desk.panel).toEqual(next);
    });

    it.each(["history", "notes", "check"] as const)("the %s button closes its own panel and replaces any other", (kind) => {
      open(first);
      desk.togglePanel(kind);
      render();
      expect(desk.panel).toEqual(first.kind === kind ? null : { kind });
    });

    it("closes whatever is open, or only the panel named", () => {
      open(first);
      for (const other of all) {
        if (other === first) continue;
        desk.closePanel(other.kind);
        render();
        expect(desk.panel).toEqual(first);
      }
      desk.closePanel(first.kind);
      render();
      expect(desk.panel).toBeNull();
      open(first);
      desk.closePanel();
      render();
      expect(desk.panel).toBeNull();
    });
  });

  it("shows another link's or scene's card in place of the first", () => {
    open(link);
    open({ kind: "link", name: "Wren" });
    expect(desk.panel).toEqual({ kind: "link", name: "Wren" });
    open(scene);
    open({ kind: "scene", id: "s2" });
    expect(desk.panel).toEqual({ kind: "scene", id: "s2" });
  });

  it.each([history, notes, scene])("closes $kind when the chapter changes", (panel) => {
    open(panel);
    openChapter("c2");
    expect(desk.panel).toBeNull();
  });

  it.each([check, link])("keeps $kind open when the chapter changes", (panel) => {
    open(panel);
    openChapter("c2");
    expect(desk.panel).toEqual(panel);
  });

  it("opens and closes Cuts from its button, and keeps it open when the chapter changes", () => {
    open(notes);
    desk.togglePanel("cuts");
    render();
    expect(desk.panel).toEqual({ kind: "cuts" });
    openChapter("c2");
    expect(desk.panel).toEqual({ kind: "cuts" });
    desk.togglePanel("cuts");
    render();
    expect(desk.panel).toBeNull();
  });

  it("opens a chapter with the Notes that Analytics asked for", () => {
    render({ view: "analytics" });
    requestPanel("c2", "notes");
    // The view changes a render before the address does.
    render({ view: "write" });
    expect(desk.panel).toBeNull();
    openChapter("c2");
    expect(desk.panel).toEqual(notes);
    // The request is used up: Notes close with the next change and stay closed on the way back.
    openChapter("c1");
    expect(desk.panel).toBeNull();
    openChapter("c2");
    expect(desk.panel).toBeNull();
  });

  it("opens the Notes that Analytics asked for on the chapter already open", () => {
    render({ view: "analytics" });
    requestPanel("c1", "notes");
    render({ view: "write" });
    expect(desk.panel).toEqual(notes);
  });

  it("opens another chapter with the History that AI changes asked for, in place of what was open", () => {
    open(notes);
    requestPanel("c2", "history");
    openChapter("c2");
    expect(desk.panel).toEqual(history);
    openChapter("c1");
    openChapter("c2");
    expect(desk.panel).toBeNull();
  });
});

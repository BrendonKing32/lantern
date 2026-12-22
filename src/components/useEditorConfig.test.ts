import { beforeEach, describe, expect, it, vi } from "vitest";
import { EditorState, StateEffect, type TransactionSpec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { useEditorConfig } from "./useEditorConfig";
import type { GuideEntry } from "../../shared/types";

// Not on a phone here: nothing to follow.
vi.mock("../phoneWriting", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../phoneWriting")>();
  return { ...actual, followVisibleViewport: () => () => {} };
});

const hooks = vi.hoisted(() => ({
  slots: [] as any[],
  index: 0,
  effects: [] as (() => void)[],
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useState(initial: unknown) {
      const index = hooks.index++;
      if (!(index in hooks.slots)) hooks.slots[index] = typeof initial === "function" ? (initial as () => unknown)() : initial;
      return [hooks.slots[index], () => {}];
    },
    useRef(initial: unknown) {
      const index = hooks.index++;
      return hooks.slots[index] ??= { current: initial };
    },
    useEffect(effect: () => void | (() => void), deps: unknown[]) {
      const index = hooks.index++;
      const previous = hooks.slots[index];
      if (previous && deps.every((dep, i) => Object.is(dep, previous.deps[i]))) return;
      hooks.effects.push(() => {
        previous?.cleanup?.();
        hooks.slots[index] = { deps, cleanup: effect() };
      });
    },
  };
});

describe("editor configuration", () => {
  type Options = Parameters<typeof useEditorConfig>[0];
  let options: Options;
  let state: EditorState;
  let onPlainText: ReturnType<typeof vi.fn<() => void>>;
  let dispatched: TransactionSpec[];
  // Enough of an EditorView for the hook's effects and `configure`.
  const view = {
    get state() { return state; },
    dispatch: (spec: TransactionSpec) => {
      dispatched.push(spec);
      state = state.update(spec).state;
    },
    hasFocus: false,
    plugin: () => null, // the grammar linter isn't running here
    contentDOM: { blur: () => {} },
  } as unknown as EditorView;

  const render = (changes: Partial<Options> = {}) => {
    options = { ...options, ...changes };
    hooks.index = 0;
    const result = useEditorConfig(options);
    for (const effect of hooks.effects.splice(0)) effect();
    return result;
  };
  const attributes = () => Object.assign({}, ...state.facet(EditorView.contentAttributes).map((a) => (typeof a === "function" ? {} : a)));

  beforeEach(() => {
    hooks.slots = [];
    hooks.effects = [];
    dispatched = [];
    onPlainText = vi.fn<() => void>();
    options = {
      view: { current: null },
      chapterId: "c",
      entries: [],
      onOpenLink: () => {},
      labelSnapshot: null,
      sceneLabelsOn: true,
      onOpenScene: () => {},
      grammarOn: true,
      dialect: "american",
      projectId: "p",
      readOnly: false,
      readOnlyRef: { current: false },
      plainText: false,
      typewriter: false,
      dimming: false,
      lens: null,
      leading: [],
      notes: { notes: () => [], add: () => {}, open: () => {}, changed: () => {} },
      onPlainText,
    };
  });

  it("keeps one extensions array across renders and option changes", () => {
    const first = render().extensions;
    expect(render().extensions).toBe(first);

    state = EditorState.create({ doc: "The lamp was lit.", extensions: first });
    render({ view: { current: view } });
    const entries: GuideEntry[] = [];
    for (const change of [
      { grammarOn: false }, { readOnly: true, readOnlyRef: { current: true } }, { plainText: true }, { typewriter: true },
      { dimming: true }, { sceneLabelsOn: false }, { dialect: "british" as const }, { entries }, { projectId: "q" },
      { grammarOn: true }, { readOnly: false, readOnlyRef: { current: false } }, { plainText: false },
    ]) {
      expect(render(change).extensions).toBe(first);
    }
    expect(onPlainText).toHaveBeenCalledTimes(1);
  });

  it("keeps read aloud's extensions first", () => {
    const reading = [EditorState.readOnly.of(false)];
    expect(render({ leading: reading }).extensions[0]).toBe(reading[0]);
  });

  it("switches options on the editor without changing its text or selection", () => {
    const { extensions } = render();
    state = EditorState.create({ doc: "The lamp was lit.", selection: { anchor: 4, head: 8 }, extensions });
    render({ view: { current: view } });
    expect(attributes().spellcheck).toBe("false");

    render({ grammarOn: false });
    expect(attributes().spellcheck).toBe("true");
    render({ readOnly: true, readOnlyRef: { current: true } });
    expect(state.readOnly).toBe(true);
    expect(attributes()["aria-readonly"]).toBe("true");
    expect(state.doc.toString()).toBe("The lamp was lit.");
    expect(state.selection.main).toMatchObject({ anchor: 4, head: 8 });
  });

  it("sets every option on a new editor from the latest values, after the editor's own effects", () => {
    const { extensions } = render();
    state = EditorState.create({ doc: "The lamp was lit.", extensions });
    const config = render({ grammarOn: false, readOnly: true, readOnlyRef: { current: true } });
    const notesFirst = StateEffect.define<null>().of(null);
    config.configure(view, notesFirst);
    expect(dispatched).toHaveLength(1);
    const effects = [dispatched[0].effects].flat();
    expect(effects).toHaveLength(8);
    expect(effects[0]).toBe(notesFirst);
    expect(attributes().spellcheck).toBe("true");
    expect(state.readOnly).toBe(true);
  });
});

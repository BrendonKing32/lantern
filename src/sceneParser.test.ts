import { EditorState, type TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { beforeEach, describe, expect, it, vi } from "vitest";

// shared/scenes (and marked with it) loads on its own; until it has, nothing that needs it may
// fail or block the editor.

let release: () => void;

beforeEach(() => {
  vi.resetModules();
  const gate = new Promise<void>((resolve) => (release = resolve));
  vi.doMock("../shared/scenes", async (importOriginal) => {
    await gate;
    return importOriginal();
  });
});

function editor(doc: string, at = doc.length) {
  let state = EditorState.create({ doc, selection: { anchor: at } });
  return {
    get state() { return state; },
    dispatch: (...specs: TransactionSpec[]) => { state = state.update(...specs).state; },
    focus: () => {},
  } as unknown as EditorView;
}

describe("scene parser", () => {
  it("starts loading when first asked for and is there once it has", async () => {
    const { sceneParser, sceneParserLoader } = await import("./sceneParser");
    expect(sceneParser()).toBeUndefined();
    release();
    const parser = await sceneParserLoader.load();
    expect(sceneParser()).toBe(parser);
    expect(parser.countScenePassages("One\n\n***\n\nTwo")).toBe(2);
  });

  it("reveals a scene once it has loaded; until then the caller tries again", async () => {
    const { revealSceneAt } = await import("./editorPassage");
    const { sceneParserLoader } = await import("./sceneParser");
    const view = editor("One\n\n***\n\nTwo", 0);
    expect(revealSceneAt(view, 1, false)).toBe(false);
    expect(view.state.selection.main.head).toBe(0);
    release();
    await sceneParserLoader.load();
    expect(revealSceneAt(view, 1, false)).toBe(true);
    expect(view.state.selection.main.head).toBe("One\n\n***\n".length);
  });

  it("inserts a scene break before it has loaded, then the chapter's usual one", async () => {
    const { insertSceneBreak } = await import("./sceneLabels");
    const { sceneParserLoader } = await import("./sceneParser");
    const text = "One\n\n---\n\nTwo";
    const early = editor(text);
    expect(insertSceneBreak(early)).toBe(true);
    expect(early.state.doc.toString()).toBe(`${text}\n\n***\n\n`);
    release();
    await sceneParserLoader.load();
    const later = editor(text);
    expect(insertSceneBreak(later)).toBe(true);
    expect(later.state.doc.toString()).toBe(`${text}\n\n---\n\n`);
  });
});

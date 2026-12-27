import { describe, expect, it, vi } from "vitest";
import { history, undo } from "@codemirror/commands";
import { EditorSelection, EditorState, type TransactionSpec } from "@codemirror/state";
import { MAX_CUT_CHARS } from "../shared/cuts";
import type { Cut } from "../shared/types";
import { countWords } from "../shared/wordcount";
import { passageBeingSetAside, putIn, selectionProblem, setAside } from "./cuts";
import { movedWords, movedWordsHistory, wordsChanged } from "./movedWords";

const cutOf = (body: string): Cut => ({
  id: "c1", project_id: "p", chapter_id: "ch", chapter_title: "One", body, word_count: countWords(body), note: "",
  put_back_at: null, created_at: "", updated_at: "",
});

/** An open chapter with `selected` selected, keeping what each edit counted. */
function chapter(doc: string, selected = "") {
  const from = doc.indexOf(selected);
  const moves: number[] = [];
  let revised = 0;
  let open = true;
  let replacement: string | null = null;
  const editor = {
    state: EditorState.create({
      doc, selection: { anchor: from, head: from + selected.length },
      extensions: [history(), movedWordsHistory, passageBeingSetAside],
    }),
    dispatch(...specs: unknown[]) {
      const [spec] = specs as (TransactionSpec & { startState?: EditorState })[];
      const tr = spec.startState ? (spec as unknown as ReturnType<EditorState["update"]>) : editor.state.update(spec);
      for (const effect of tr.effects) if (effect.is(movedWords)) moves.push(effect.value);
      revised += wordsChanged({ changes: tr.changes, startState: tr.startState, transactions: [tr] }).revised;
      editor.state = tr.state;
    },
  };
  const text = () => replacement ?? editor.state.doc.toString();
  return {
    editor, text, moves,
    revised: () => revised,
    close: () => { open = false; },
    replace: (next: string) => { replacement = next; },
    type: (at: number, insert: string) => editor.dispatch({ changes: { from: at, insert }, userEvent: "input.type" }),
    erase: (from: number, to: number) => editor.dispatch({ changes: { from, to }, userEvent: "delete" }),
    undo: () => undo({ state: editor.state, dispatch: (tr) => editor.dispatch(tr) }),
    /** Set the selection aside, doing `meanwhile` while the request is out. */
    setAside: async (meanwhile: () => void = () => {}, discarded = true) => {
      const discard = vi.fn(async () => discarded);
      const result = await setAside({
        editor: editor as never, isCurrent: () => open && replacement === null, text, discard,
        store: async (body) => { meanwhile(); return cutOf(body); },
      });
      return { result, discard };
    },
  };
}

describe("setting a passage aside", () => {
  const TEXT = "One two.\n\n  Three four. \n\nFive.";
  const PASSAGE = "  Three four. ";

  it("stores the passage before taking out exactly those characters", async () => {
    const c = chapter(TEXT, PASSAGE);
    let during = "";
    const { result, discard } = await c.setAside(() => { during = c.text(); });
    expect(during).toBe(TEXT);
    expect(result).toEqual({ kind: "done", cut: cutOf(PASSAGE) });
    expect(discard).not.toHaveBeenCalled();
    expect(c.text()).toBe("One two.\n\n\n\nFive.");
    expect(c.moves).toEqual([-2]);
    expect(c.revised()).toBe(0);
    expect(c.editor.state.field(passageBeingSetAside)).toBeNull();
  });

  it("counts the chapter's change, not the passage's, where words join", async () => {
    const c = chapter("sun and light", " and ");
    await c.setAside();
    expect(c.text()).toBe("sunlight");
    expect(c.moves).toEqual([-2]);
  });

  it("marks a move that changes no count, so it isn't counted as revision", async () => {
    const c = chapter("unhappy ending", "un");
    await c.setAside();
    expect(c.text()).toBe("happy ending");
    expect(c.moves).toHaveLength(1);
    expect(c.moves[0]).toBeCloseTo(0);
    expect(c.revised()).toBe(0);
  });

  it("leaves the chapter alone when the cut isn't stored", async () => {
    const c = chapter(TEXT, PASSAGE);
    const error = new TypeError("offline");
    const result = await setAside({
      editor: c.editor as never, isCurrent: () => true, text: c.text, discard: vi.fn(), store: () => Promise.reject(error),
    });
    expect(result).toEqual({ kind: "failed", error });
    expect(c.text()).toBe(TEXT);
    expect(c.moves).toEqual([]);
    expect(c.editor.state.field(passageBeingSetAside)).toBeNull();
  });

  it("follows the passage through typing before it, after it and at its edges", async () => {
    const c = chapter(TEXT, PASSAGE);
    const { result } = await c.setAside(() => {
      c.type(0, "Zero. ");
      const { from, to } = c.editor.state.field(passageBeingSetAside)!;
      c.type(to, "after");
      c.type(from, "before");
      c.type(c.text().length, " Six.");
    });
    expect(result.kind).toBe("done");
    expect(c.text()).toBe("Zero. One two.\n\nbeforeafter\n\nFive. Six.");
  });

  it("takes out nothing and deletes the cut when the passage was edited", async () => {
    const c = chapter(TEXT, PASSAGE);
    const { result, discard } = await c.setAside(() => c.type(TEXT.indexOf("four"), "and "));
    expect(result).toEqual({ kind: "changed", kept: null });
    expect(discard).toHaveBeenCalledOnce();
    expect(c.text()).toBe(TEXT.replace("four", "and four"));
    expect(c.moves).toEqual([]);
  });

  it("takes out nothing when the chapter was closed, and says so when the cut couldn't be deleted", async () => {
    const c = chapter(TEXT, PASSAGE);
    const { result } = await c.setAside(c.close, false);
    expect(result).toEqual({ kind: "changed", kept: cutOf(PASSAGE) });
    expect(c.text()).toBe(TEXT);
  });

  it("keeps the cut when it's the only copy left", async () => {
    const erased = chapter(TEXT, PASSAGE);
    const from = TEXT.indexOf(PASSAGE);
    const first = await erased.setAside(() => erased.erase(from, from + PASSAGE.length));
    expect(first.result).toEqual({ kind: "gone", cut: cutOf(PASSAGE) });
    expect(first.discard).not.toHaveBeenCalled();

    const replaced = chapter(TEXT, PASSAGE);
    const second = await replaced.setAside(() => replaced.replace("Another version."));
    expect(second.result.kind).toBe("gone");
    expect(second.discard).not.toHaveBeenCalled();

    const same = chapter(TEXT, PASSAGE);
    const third = await same.setAside(() => same.replace(`${TEXT} More.`));
    expect(third.result.kind).toBe("changed");
    expect(third.discard).toHaveBeenCalledOnce();
  });

  it("is one Undo, apart from typing just before and after", async () => {
    const c = chapter(TEXT, PASSAGE);
    await c.setAside(() => c.type(0, "Zero. "));
    c.type(0, "New. ");
    c.undo();
    expect(c.text()).toBe("Zero. One two.\n\n\n\nFive.");
    c.undo();
    expect(c.text()).toBe(`Zero. ${TEXT}`);
    expect(c.moves).toEqual([-2, 2]);
    c.undo();
    expect(c.text()).toBe(TEXT);
  });
});

describe("putting a passage back", () => {
  const put = (state: EditorState, body: string) => state.update(putIn(state, body));

  it("inserts exactly the cut at the caret and leaves the caret after it", () => {
    const state = EditorState.create({ doc: "One. Four.", selection: { anchor: 5 } });
    const tr = put(state, "  Two\n\nthree. ");
    expect(tr.state.doc.toString()).toBe("One.   Two\n\nthree. Four.");
    expect(tr.state.selection.main).toMatchObject({ from: 19, to: 19 });
    expect(tr.effects.find((e) => e.is(movedWords))?.value).toBe(2);
  });

  it("goes after a selection, whichever way it was made, and replaces none of it", () => {
    for (const range of [EditorSelection.range(0, 3), EditorSelection.range(3, 0)]) {
      const state = EditorState.create({ doc: "One. Four.", selection: range });
      expect(put(state, "!").state.doc.toString()).toBe("One!. Four.");
    }
  });
});

describe("what can be set aside", () => {
  const problem = (doc: string, from: number, to: number, offline = false) =>
    selectionProblem(EditorState.create({ doc, selection: { anchor: from, head: to } }), offline);

  it("needs a selection with something in it", () => {
    expect(problem("One two", 3, 3)).toBe("Select a passage in the chapter, then choose Set aside.");
    expect(problem("One \n\n two", 3, 7)).toBe("Select a passage in the chapter, then choose Set aside.");
    expect(problem("One two", 0, 3)).toBeNull();
  });

  it("has a limit, and needs a connection", () => {
    const long = "a".repeat(MAX_CUT_CHARS + 1);
    expect(problem(long, 0, MAX_CUT_CHARS)).toBeNull();
    expect(problem(long, 0, MAX_CUT_CHARS + 1)).toBe("Select a passage of 50,000 characters or fewer.");
    expect(problem("One two", 0, 3, true)).toBe("Setting a passage aside needs a connection. Reconnect and try again.");
  });
});

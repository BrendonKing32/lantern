import { EditorState, type Transaction } from "@codemirror/state";
import { ViewPlugin, type DecorationSet, type EditorView, type ViewUpdate } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BibleEntry } from "../shared/types";
import { entriesChanged, wikilinkMarks } from "./wikilinkEditor";

describe("wikilink decorations", () => {
  afterEach(() => vi.restoreAllMocks());

  it("reuses the entry index for edits and viewport changes, and refreshes it when entries change", () => {
    const entries: BibleEntry[] = [{
      id: "1", project_id: "p", kind: "character", name: "Mara", aliases: ["Captain"],
      body: "", created_at: "", updated_at: "",
    }];
    const host = { entries: vi.fn(() => entries), open: vi.fn() };
    const fromClass = vi.spyOn(ViewPlugin, "fromClass");
    wikilinkMarks(host);

    let state = EditorState.create({ doc: "[[Mara]]\n[[Captain]]\n[[Stranger]]" });
    let visibleRanges = [{ from: 0, to: state.doc.line(1).to }];
    const view = {
      get state() { return state; },
      get visibleRanges() { return visibleRanges; },
    } as unknown as EditorView;
    const Plugin = fromClass.mock.calls[0][0];
    const plugin = new Plugin(view, undefined);
    const classes = () => {
      const result: string[] = [];
      const decorations = (plugin as { decorations: DecorationSet }).decorations;
      decorations.between(0, state.doc.length, (_from, _to, value) => { result.push(value.spec.class); });
      return result;
    };
    const update = (transactions: readonly Transaction[], docChanged = false, viewportChanged = false) => {
      plugin.update!({ view, transactions, docChanged, viewportChanged } as ViewUpdate);
    };

    expect(classes()).toEqual(["cm-wikilink"]);
    const edit = state.update({ changes: { from: 2, to: 6, insert: "Stranger" } });
    state = edit.state;
    visibleRanges = [{ from: 0, to: state.doc.line(1).to }];
    update([edit], true);
    expect(classes()).toEqual(["cm-wikilink cm-wikilink-missing"]);

    visibleRanges = [{ from: state.doc.line(2).from, to: state.doc.length }];
    update([], false, true);
    expect(classes()).toEqual(["cm-wikilink", "cm-wikilink cm-wikilink-missing"]);
    expect(host.entries).toHaveBeenCalledTimes(1);

    entries[0].aliases = ["Stranger"];
    update([state.update({ effects: entriesChanged.of(null) })]);
    expect(classes()).toEqual(["cm-wikilink cm-wikilink-missing", "cm-wikilink"]);
    expect(host.entries).toHaveBeenCalledTimes(2);

    const recreated = new Plugin(view, undefined);
    const recreatedClasses: string[] = [];
    (recreated as { decorations: DecorationSet }).decorations.between(
      0, state.doc.length, (_from, _to, value) => { recreatedClasses.push(value.spec.class); },
    );
    expect(recreatedClasses).toEqual(["cm-wikilink cm-wikilink-missing", "cm-wikilink"]);
    expect(host.entries).toHaveBeenCalledTimes(3);
  });
});

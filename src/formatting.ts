import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { EditorSelection, Prec, type EditorState, type SelectionRange } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, keymap, type Command, type DecorationSet, type ViewUpdate } from "@codemirror/view";

type Format = "bold" | "italic" | "underline" | "strike";

const formats = {
  bold: { open: "**", close: "**", node: "StrongEmphasis" },
  italic: { open: "*", close: "*", node: "Emphasis" },
  underline: { open: "<u>", close: "</u>", node: "" },
  strike: { open: "~~", close: "~~", node: "Strikethrough" },
};

const onlyMarks = (text: string) => /^(?:[*_~]|<\/?u>)*$/.test(text);

function formatRange(state: EditorState, range: SelectionRange, format: Format) {
  const { open, close, node: name } = formats[format];
  const selected = state.sliceDoc(range.from, range.to);
  const leading = selected.length - selected.trimStart().length;
  const trailing = selected.length - selected.trimEnd().length;
  const from = range.empty ? range.from : range.from + leading;
  const to = range.empty ? range.to : range.to - trailing;
  if (to < from || (!range.empty && from === to)) return { range };

  let wrapped: { from: number; to: number; size: number } | undefined;
  const tree = ensureSyntaxTree(state, Math.min(state.doc.length, to + close.length), 50) ?? syntaxTree(state);
  if (name) {
    tree.iterate({
      from: Math.max(0, from - 3),
      to: Math.min(state.doc.length, to + 3),
      enter(node) {
        if (node.name !== name) return;
        const size = format === "italic" ? 1 : 2;
        if (node.from <= from && node.to >= to &&
            to >= node.from + size && from <= node.to - size &&
            onlyMarks(state.sliceDoc(node.from + size, Math.max(node.from + size, from))) &&
            onlyMarks(state.sliceDoc(Math.min(node.to - size, to), node.to - size))) {
          wrapped = { from: node.from, to: node.to, size };
        }
      },
    });
  } else {
    for (const span of underlineRanges(state)) {
      if (span.from <= from && span.to >= to &&
          to >= span.from + open.length && from <= span.to - close.length &&
          onlyMarks(state.sliceDoc(span.from + open.length, Math.max(span.from + open.length, from))) &&
          onlyMarks(state.sliceDoc(Math.min(span.to - close.length, to), span.to - close.length))) {
        wrapped = { ...span, size: open.length };
        break;
      }
    }
  }

  const start = wrapped?.from ?? from;
  const end = wrapped?.to ?? to;
  const text = wrapped
    ? state.sliceDoc(start + wrapped.size, end - (format === "underline" ? close.length : wrapped.size))
    : `${open}${state.sliceDoc(from, to)}${close}`;
  const anchor = wrapped ? Math.max(start, from - wrapped.size) : start + open.length;
  const head = wrapped ? Math.min(start + text.length, to - wrapped.size) : anchor + to - from;
  return {
    changes: { from: start, to: end, insert: text },
    range: range.anchor > range.head
      ? EditorSelection.range(head, anchor)
      : EditorSelection.range(anchor, head),
  };
}

export function toggleFormat(format: Format): Command {
  return (view) => {
    if (view.state.readOnly) return false;
    const { state } = view;
    view.dispatch(state.changeByRange((range) => {
      const text = state.sliceDoc(range.from, range.to);
      const breaks = [...text.matchAll(/\n[ \t]*\n/g)];
      if (!breaks.length) return formatRange(state, range, format);

      const changes = [];
      let offset = 0;
      let start = range.from;
      let from: number | undefined;
      let to = range.to;
      // Inline Markdown cannot cross a blank line, so style each paragraph separately.
      for (let i = 0; i <= breaks.length; i++) {
        const end = i < breaks.length ? range.from + breaks[i].index : range.to;
        if (end > start) {
          const result = formatRange(state, EditorSelection.range(start, end), format);
          if (result.changes) {
            changes.push(result.changes);
            from ??= result.range.from + offset;
            to = result.range.to + offset;
            offset += result.changes.insert.length - (result.changes.to - result.changes.from);
          }
        }
        start = end + (breaks[i]?.[0].length ?? 0);
      }
      if (from === undefined) return { range };
      return {
        changes,
        range: range.anchor > range.head ? EditorSelection.range(to, from) : EditorSelection.range(from, to),
      };
    }), { scrollIntoView: true, userEvent: "input" });
    return true;
  };
}

function underlineRanges(state: EditorState) {
  const starts: number[] = [];
  const spans: { from: number; to: number }[] = [];
  syntaxTree(state).iterate({
    enter(node) {
      if (node.name !== "HTMLTag") return;
      const tag = state.sliceDoc(node.from, node.to);
      if (tag === "<u>") starts.push(node.from);
      else if (tag === "</u>") {
        const from = starts.pop();
        if (from !== undefined) spans.push({ from, to: node.to });
      }
    },
  });
  return spans;
}

function underlineMarks(view: EditorView): DecorationSet {
  return Decoration.set(underlineRanges(view.state)
    .filter((span) => span.from + 3 < span.to - 4)
    .map((span) => Decoration.mark({ class: "cm-prose-underline" }).range(span.from + 3, span.to - 4)), true);
}

const underlines = ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  constructor(view: EditorView) { this.decorations = underlineMarks(view); }
  update(update: ViewUpdate) {
    if (update.docChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) {
      this.decorations = underlineMarks(update.view);
    }
  }
}, { decorations: (plugin) => plugin.decorations });

export const formatting = [
  Prec.high(keymap.of([
    { key: "Mod-b", run: toggleFormat("bold") },
    { key: "Mod-i", run: toggleFormat("italic") },
    { key: "Mod-u", run: toggleFormat("underline") },
    { key: "Mod-Shift-x", run: toggleFormat("strike") },
  ])),
  underlines,
  EditorView.baseTheme({ ".cm-prose-underline": { textDecoration: "underline" } }),
];

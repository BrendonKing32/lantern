import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { ChangeSet, EditorSelection, Prec, type EditorState, type SelectionRange } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, keymap, type Command, type DecorationSet, type ViewUpdate } from "@codemirror/view";

type Format = "bold" | "italic" | "underline" | "strike" | "code";

const formats = {
  bold: { open: "**", close: "**", node: "StrongEmphasis" },
  italic: { open: "*", close: "*", node: "Emphasis" },
  underline: { open: "<u>", close: "</u>", node: "" },
  strike: { open: "~~", close: "~~", node: "Strikethrough" },
  code: { open: "`", close: "`", node: "" },
};

const onlyMarks = (text: string) => /^(?:[*_~]|<\/?u>)*$/.test(text);

function formatRange(state: EditorState, range: SelectionRange, format: Format) {
  let { open, close } = formats[format];
  const { node: name } = formats[format];
  const selected = state.sliceDoc(range.from, range.to);
  const leading = selected.length - selected.trimStart().length;
  const trailing = selected.length - selected.trimEnd().length;
  const from = range.empty ? range.from : range.from + leading;
  const to = range.empty ? range.to : range.to - trailing;
  if (to < from || (!range.empty && from === to)) return { range };

  let wrapped: { from: number; to: number; open: number; close: number } | undefined;
  const tree = ensureSyntaxTree(state, format === "code" ? state.doc.lineAt(to).to : Math.min(state.doc.length, to + close.length), 50) ?? syntaxTree(state);
  if (format === "code") {
    tree.iterate({
      from,
      to,
      enter(node) {
        if (node.name !== "InlineCode") return;
        const first = node.node.firstChild;
        const last = node.node.lastChild;
        if (!first || !last || first.name !== "CodeMark" || last.name !== "CodeMark" || first === last) return;
        const content = state.sliceDoc(first.to, last.from);
        const padded = content.startsWith(" ") && content.endsWith(" ") &&
          (content[1] === "`" || content[content.length - 2] === "`");
        const padding = padded ? 1 : 0;
        if (from >= node.from && from <= last.from && to >= first.to && to <= node.to &&
            /^\s*$/.test(state.sliceDoc(first.to, Math.max(first.to, from))) &&
            /^\s*$/.test(state.sliceDoc(Math.min(last.from, to), last.from))) {
          wrapped = { from: node.from, to: node.to, open: first.to - node.from + padding, close: node.to - last.from + padding };
        }
      },
    });
    if (!wrapped && range.empty && from > 0 && to < state.doc.length &&
        state.sliceDoc(from - 1, to + 1) === "``" &&
        state.sliceDoc(Math.max(0, from - 2), from - 1) !== "`" &&
        state.sliceDoc(to + 1, Math.min(state.doc.length, to + 2)) !== "`") {
      wrapped = { from: from - 1, to: to + 1, open: 1, close: 1 };
    }
    if (!wrapped) {
      const content = state.sliceDoc(from, to);
      let width = 1;
      for (const match of content.matchAll(/`+/g)) width = Math.max(width, match[0].length + 1);
      const padding = content.startsWith("`") || content.endsWith("`") ? " " : "";
      open = "`".repeat(width) + padding;
      close = padding + "`".repeat(width);
    }
  } else if (name) {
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
          wrapped = { from: node.from, to: node.to, open: size, close: size };
        }
      },
    });
  } else if (format === "underline") {
    for (const span of underlineRanges(state)) {
      if (span.from <= from && span.to >= to &&
          to >= span.from + open.length && from <= span.to - close.length &&
          onlyMarks(state.sliceDoc(span.from + open.length, Math.max(span.from + open.length, from))) &&
          onlyMarks(state.sliceDoc(Math.min(span.to - close.length, to), span.to - close.length))) {
        wrapped = { ...span, open: open.length, close: close.length };
        break;
      }
    }
  }

  const start = wrapped?.from ?? from;
  const end = wrapped?.to ?? to;
  const text = wrapped
    ? state.sliceDoc(start + wrapped.open, end - wrapped.close)
    : `${open}${state.sliceDoc(from, to)}${close}`;
  const anchor = wrapped ? Math.max(start, from - wrapped.open) : start + open.length;
  const head = wrapped ? Math.min(start + text.length, to - wrapped.open) : anchor + to - from;
  return {
    changes: { from: start, to: end, insert: text },
    range: range.anchor > range.head
      ? EditorSelection.range(head, anchor)
      : EditorSelection.range(anchor, head),
  };
}

type LineStyle = "heading1" | "heading2" | "heading3" | "heading4" | "heading5" | "heading6" | "bullets" | "numbered" | "quote";

function linePrefix(style: LineStyle, text: string, index: number, remove: boolean): { from: number; to: number; insert: string } | null {
  const heading = /^(#{1,6})(?:[ \t]+|$)/.exec(text);
  if (style.startsWith("heading")) {
    const level = Number(style.slice(-1));
    if (remove) return heading ? { from: 0, to: heading[0].length, insert: "" } : null;
    const marker = `${"#".repeat(level)} `;
    return { from: 0, to: heading?.[0].length ?? 0, insert: marker };
  }
  const bullet = /^(?:[-*+])[ \t]+/.exec(text);
  const numbered = /^\d+[.)][ \t]+/.exec(text);
  if (style === "bullets") {
    if (remove) return bullet ? { from: 0, to: bullet[0].length, insert: "" } : null;
    return { from: 0, to: bullet?.[0].length ?? numbered?.[0].length ?? 0, insert: "- " };
  }
  if (style === "numbered") {
    if (remove) return numbered ? { from: 0, to: numbered[0].length, insert: "" } : null;
    return { from: 0, to: bullet?.[0].length ?? numbered?.[0].length ?? 0, insert: `${index + 1}. ` };
  }
  const quote = /^(?:>[ \t]?)+/.exec(text);
  if (remove) return quote ? { from: 0, to: quote[0].length, insert: "" } : null;
  return quote ? null : { from: 0, to: 0, insert: "> " };
}

export function toggleLines(style: LineStyle): Command {
  return (view) => {
    if (view.state.readOnly) return false;
    const { state } = view;
    view.dispatch(state.changeByRange((range) => {
      const first = state.doc.lineAt(range.from).number;
      const endLine = state.doc.lineAt(range.to);
      const last = range.to > range.from && range.to === endLine.from ? endLine.number - 1 : endLine.number;
      const lines = Array.from({ length: Math.max(1, last - first + 1) }, (_, i) => state.doc.line(first + i));
      const nonempty = lines.filter((line) => line.text.trim());
      const remove = style.startsWith("heading")
        ? nonempty.length > 0 && nonempty.every((line) => new RegExp(`^#{${style.slice(-1)}}(?:[ \\t]+|$)`).test(line.text))
        : style === "bullets"
          ? nonempty.length > 0 && nonempty.every((line) => /^(?:[-*+])[ \t]+/.test(line.text))
          : style === "numbered"
            ? nonempty.length > 0 && nonempty.every((line) => /^\d+[.)][ \t]+/.test(line.text))
            : nonempty.length > 0 && nonempty.every((line) => /^>/.test(line.text));
      let item = 0;
      const specs = lines.flatMap((line) => {
        if (!range.empty && !line.text.trim()) return [];
        const index = item;
        if (line.text.trim()) item++;
        const prefix = !line.text.trim()
          ? !range.empty
            ? null
            : style.startsWith("heading")
              ? linePrefix(style, line.text, index, remove)
              : { from: 0, to: 0, insert: style === "bullets" ? "- " : style === "numbered" ? "1. " : "> " }
          : linePrefix(style, line.text, index, remove);
        return prefix ? [{ from: line.from + prefix.from, to: line.from + prefix.to, insert: prefix.insert }] : [];
      });
      if (!specs.length) return { range };
      const changes = ChangeSet.of(specs, state.doc.length);
      return { changes, range: range.empty ? EditorSelection.cursor(changes.mapPos(range.head, 1)) : range.map(changes) };
    }), { scrollIntoView: true, userEvent: "input" });
    return true;
  };
}

export const insertMarkdownLink: Command = (view) => {
  if (view.state.readOnly) return false;
  const { state } = view;
  view.dispatch(state.changeByRange((range) => {
    const text = state.sliceDoc(range.from, range.to);
    const insert = `[${text}](url)`;
    const from = range.from;
    const urlFrom = from + text.length + 3;
    return {
      changes: { from, to: range.to, insert },
      range: EditorSelection.range(urlFrom, urlFrom + 3),
    };
  }), { scrollIntoView: true, userEvent: "input" });
  return true;
};

const showMarkdownReference: Command = () => {
  requestMarkdownReference();
  return true;
};

export function requestMarkdownReference() {
  window.dispatchEvent(new Event("lantern:markdown-reference"));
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

/** How underlined text looks; the commands work without it (plain-text writing on a phone). */
export const formattingMarks = [
  underlines,
  EditorView.baseTheme({ ".cm-prose-underline": { textDecoration: "underline" } }),
];

export const formattingCommands = [
  Prec.high(keymap.of([
    { key: "Mod-b", run: toggleFormat("bold") },
    { key: "Mod-i", run: toggleFormat("italic") },
    { key: "Mod-u", run: toggleFormat("underline") },
    { key: "Mod-Shift-x", run: toggleFormat("strike") },
    { key: "Mod-Shift-c", run: toggleFormat("code") },
    { key: "Mod-k", run: insertMarkdownLink },
    ...([1, 2, 3, 4, 5, 6] as const).map((level) => ({
      key: `Mod-Alt-${level}`,
      run: toggleLines(`heading${level}` as LineStyle),
    })),
    { key: "Mod-Shift-7", run: toggleLines("numbered") },
    { key: "Mod-Shift-8", run: toggleLines("bullets") },
    { key: "Mod-Shift-.", run: toggleLines("quote") },
    { key: "Mod-Shift-/", run: showMarkdownReference },
  ])),
];

export const formatting = [...formattingCommands, ...formattingMarks];

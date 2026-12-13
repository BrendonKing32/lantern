import { strFromU8, unzipSync } from "fflate";
import type { ImportWarning } from "./plan";
import { endMarker, MAX_COMMENTS, startMarker, stripMarkers, type ImportComment } from "./comments";
import { escapeInline, escapeLineStarts, isSceneBreak, titleFromName, type Block, type ParsedFile } from "./split";
import { child, elements, find, findAll, parseXml, textOf, type XmlElement } from "./xml";

interface Style {
  name: string;
  basedOn?: string;
  outline?: number;
  pageBreak?: boolean;
}

/** A run of text with the formatting that becomes markdown. */
interface Segment {
  text: string;
  italic: boolean;
  bold: boolean;
}

const on = (prop: XmlElement | undefined) => !!prop && !["0", "false", "off"].includes(prop.attrs.val ?? "");

function readStyles(xml: string | undefined): Map<string, Style> {
  const styles = new Map<string, Style>();
  if (!xml) return styles;
  for (const style of findAll(parseXml(xml), "style")) {
    const id = style.attrs.styleId;
    if (!id) continue;
    const outline = child(child(style, "pPr"), "outlineLvl")?.attrs.val;
    const pageBreak = child(child(style, "pPr"), "pageBreakBefore");
    styles.set(id, {
      name: child(style, "name")?.attrs.val ?? id,
      basedOn: child(style, "basedOn")?.attrs.val,
      outline: outline === undefined ? undefined : Number(outline),
      pageBreak: pageBreak ? on(pageBreak) : undefined,
    });
  }
  return styles;
}

/** Whether a paragraph style (or one it's based on) starts a new page. */
function stylePageBreak(styles: Map<string, Style>, styleId: string | undefined): boolean {
  for (let id = styleId, depth = 0; id && depth < 10; depth++) {
    const style = styles.get(id);
    if (style?.pageBreak !== undefined) return style.pageBreak;
    id = style?.basedOn;
  }
  return false;
}

/**
 * "title", a heading level 1 to 3, or null, following a style's based-on chain. A heading style
 * named for parts ("Part Title") counts one level up, so a book whose part and chapter titles
 * share an outline level still gets acts.
 */
function headingOf(styles: Map<string, Style>, styleId: string | undefined, outline: string | undefined): "title" | number | null {
  const level = headingLevel(styles, styleId, outline);
  if (typeof level !== "number") return level;
  const part = /\b(part|book)\b/i.test(styles.get(styleId ?? "")?.name ?? "");
  return part ? level - 1 : level;
}

function headingLevel(styles: Map<string, Style>, styleId: string | undefined, outline: string | undefined): "title" | number | null {
  if (outline !== undefined && Number(outline) <= 2) return Number(outline) + 1;
  for (let id = styleId, depth = 0; id && depth < 10; depth++) {
    const style = styles.get(id);
    const name = (style?.name ?? id).toLowerCase().replace(/\s+/g, "");
    if (name === "title") return "title";
    const heading = /^heading([1-3])$/.exec(name);
    if (heading) return Number(heading[1]);
    if (/^heading\d$/.test(name)) return null;
    if (style?.outline !== undefined && style.outline <= 2) return style.outline + 1;
    id = style?.basedOn;
  }
  return null;
}

/** Wrap merged segments in markdown, keeping markers off the surrounding whitespace. */
function formatSegments(segments: Segment[]): string {
  const merged: Segment[] = [];
  for (const s of segments) {
    const last = merged[merged.length - 1];
    if (last && last.italic === s.italic && last.bold === s.bold) last.text += s.text;
    // Whitespace between two runs with the same formatting joins them: "*one two*", not "*one* *two*".
    else if (last && !s.text.trim() && !s.text.includes("\n")) last.text += s.text;
    else merged.push({ ...s });
  }
  return merged.map(({ text, italic, bold }) => {
    const escaped = text.split("\n").map(escapeInline).join("  \n");
    const marker = italic && bold ? "***" : bold ? "**" : italic ? "*" : "";
    if (!marker || !text.trim()) return escaped;
    const [, lead, body, trail] = /^(\s*)([\s\S]*?)(\s*)$/.exec(escaped)!;
    return `${lead}${marker}${body}${marker}${trail}`;
  }).join("");
}

class Reader {
  blocks: Block[] = [];
  title = "";
  private counts = new Map<string, ImportWarning>();
  private where = "Before the first heading";
  private field: "none" | "instruction" | "result" = "none";
  private segments: Segment[] = [];
  /** Comment start markers waiting for the next text. */
  private pendingStarts = "";
  /** Comments whose range has started, by Word id. */
  private started = new Set<string>();
  /** Comments with no range, anchored to the paragraph that holds their reference. */
  private wholeParagraph: number[] = [];

  /**
   * @param comments our id for each top-level Word comment, by Word id. Replies aren't in it, so
   *   their markers are skipped; their text joins the parent's.
   */
  constructor(private styles: Map<string, Style>, private comments = new Map<string, number>()) {}

  warn(kind: ImportWarning["kind"], detail?: string) {
    const key = `${kind}\u0000${this.where}`;
    const warning = this.counts.get(key) ?? { kind, where: this.where, count: 0 };
    warning.count++;
    if (detail) warning.detail = warning.detail ? `${warning.detail}\n${detail}` : detail;
    this.counts.set(key, warning);
  }

  warnings(): ImportWarning[] {
    return [...this.counts.values()];
  }

  /** Add text to the paragraph, taking any comment starts that were waiting for it. */
  private add(text: string, italic: boolean, bold: boolean) {
    this.segments.push({ text: this.pendingStarts + text, italic, bold });
    this.pendingStarts = "";
  }

  /** A comment's range starts: its marker goes on the next text, inside that text's formatting. */
  commentStart(wordId: string | undefined) {
    const id = wordId === undefined ? undefined : this.comments.get(wordId);
    if (id === undefined || this.started.has(wordId!)) return;
    this.started.add(wordId!);
    this.pendingStarts += startMarker(id);
  }

  /** A comment's range ends: its marker goes on the text before, or on the last paragraph. */
  commentEnd(wordId: string | undefined) {
    const id = wordId === undefined ? undefined : this.comments.get(wordId);
    if (id === undefined || !this.started.has(wordId!)) return;
    const last = this.segments[this.segments.length - 1];
    if (last) last.text += endMarker(id);
    else this.endOnLastParagraph(endMarker(id));
  }

  private endOnLastParagraph(markers: string) {
    for (let i = this.blocks.length - 1; i >= 0; i--) {
      const block = this.blocks[i];
      if (block.kind === "paragraph") { block.markdown += markers; return; }
    }
  }

  /** End the paragraph in progress, as a scene break or a paragraph. */
  private flush() {
    const segments = this.segments;
    this.segments = [];
    if (this.wholeParagraph.length && segments.length) {
      segments[0] = { ...segments[0], text: this.wholeParagraph.map(startMarker).join("") + segments[0].text };
      const last = segments.length - 1;
      segments[last] = { ...segments[last], text: segments[last].text + this.wholeParagraph.map(endMarker).join("") };
    }
    this.wholeParagraph = [];
    const plain = segments.map((s) => s.text).join("");
    const visible = stripMarkers(plain);
    if (!visible.trim()) {
      // Markers on an empty paragraph move to the text around it.
      for (const ch of plain.match(/[\u{F0000}-\u{FFFFF}]/gu) ?? []) {
        if (ch.codePointAt(0)! < 0xf8000) this.pendingStarts += ch;
        else this.endOnLastParagraph(ch);
      }
      return;
    }
    if (isSceneBreak(visible)) { this.blocks.push({ kind: "break" }); return; }
    this.blocks.push({ kind: "paragraph", markdown: escapeLineStarts(formatSegments(segments)) });
  }

  private page() {
    this.flush();
    this.blocks.push({ kind: "page" });
  }

  body(node: XmlElement) {
    for (const el of elements(node)) {
      if (el.name === "commentRangeStart") this.commentStart(el.attrs.id);
      else if (el.name === "commentRangeEnd") this.commentEnd(el.attrs.id);
      else if (el.name === "p") this.paragraph(el);
      else if (el.name === "tbl") {
        this.warn("table");
        for (const cell of findAll(el, "tc")) this.body(cell);
      } else if (el.name === "sdt") this.body(child(el, "sdtContent") ?? el);
      else if (el.name === "customXml" || el.name === "ins" || el.name === "moveTo") this.body(el);
    }
  }

  private paragraph(p: XmlElement) {
    const props = child(p, "pPr");
    const styleId = child(props, "pStyle")?.attrs.val;
    const ownBreak = child(props, "pageBreakBefore");
    if (ownBreak ? on(ownBreak) : stylePageBreak(this.styles, styleId)) this.page();
    const kind = headingOf(this.styles, styleId, child(props, "outlineLvl")?.attrs.val);
    this.inline(p);
    if (kind !== null) {
      const raw = this.segments.map((s) => s.text).join("");
      const text = stripMarkers(raw).replace(/\s+/g, " ").trim();
      this.segments = [];
      // A comment that starts in a heading anchors from the text after it.
      for (const ch of raw.match(/[\u{F0000}-\u{F7FFF}]/gu) ?? []) this.pendingStarts += ch;
      this.wholeParagraph = [];
      if (text && kind === "title") { if (!this.title) this.title = text; }
      else if (text) {
        this.blocks.push({ kind: "heading", level: kind as number, text: escapeInline(text) });
        this.where = text;
      }
    } else if (this.styles.get(styleId ?? "")?.name === "Scene Break" && this.segments.map((x) => x.text).join("").trim() === "END") {
      // The end marker Lantern's own Word export adds; an author's own "THE END" is kept.
      this.segments = [];
    } else {
      this.flush();
    }
    if (child(props, "sectPr")) this.page();
  }

  /** Runs and the elements that hold them, in document order. */
  private inline(node: XmlElement) {
    for (const el of elements(node)) {
      switch (el.name) {
        case "r": this.run(el); break;
        case "hyperlink": case "smartTag": case "customXml": case "fldSimple": case "ins": case "moveTo": case "sdt": case "sdtContent":
          if (el.name === "ins" || el.name === "moveTo") this.warn("tracked-change");
          this.inline(el);
          break;
        case "del": case "moveFrom": this.warn("tracked-change"); break;
        case "commentRangeStart": this.commentStart(el.attrs.id); break;
        case "commentRangeEnd": this.commentEnd(el.attrs.id); break;
        default: break;
      }
    }
  }

  private run(r: XmlElement) {
    const props = child(r, "rPr");
    const italic = on(child(props, "i"));
    const bold = on(child(props, "b"));
    const add = (text: string) => this.add(text, italic, bold);
    for (const el of elements(r)) {
      switch (el.name) {
        case "fldChar": {
          const type = el.attrs.fldCharType;
          this.field = type === "begin" ? "instruction" : type === "separate" ? "result" : "none";
          break;
        }
        case "instrText": break;
        case "t": if (this.field !== "instruction") add(textOf(el)); break;
        case "tab": add("\t"); break;
        case "noBreakHyphen": add("-"); break;
        case "br": case "cr":
          if (el.attrs.type === "page") this.page();
          else add("\n");
          break;
        case "drawing": case "pict": case "object":
          if (find(el, "txbxContent")) this.warn("unknown", "A text box wasn't imported.");
          else this.warn("image");
          break;
        case "commentReference": {
          const id = this.comments.get(el.attrs.id);
          if (id !== undefined && !this.started.has(el.attrs.id)) { this.started.add(el.attrs.id); this.wholeParagraph.push(id); }
          break;
        }
        case "footnoteReference": case "endnoteReference":
          this.warn("footnote", `\u0000${el.name === "footnoteReference" ? "f" : "e"}${el.attrs.id}`);
          break;
        default: break;
      }
    }
  }
}

/** Footnote and endnote text by id ("f2", "e1"), skipping Word's separator notes. */
function noteTexts(files: Record<string, Uint8Array>): Map<string, string> {
  const notes = new Map<string, string>();
  for (const [file, prefix, tag] of [["word/footnotes.xml", "f", "footnote"], ["word/endnotes.xml", "e", "endnote"]] as const) {
    if (!files[file]) continue;
    for (const note of findAll(parseXml(strFromU8(files[file])), tag)) {
      if (note.attrs.type && note.attrs.type !== "normal") continue;
      notes.set(`${prefix}${note.attrs.id}`, findAll(note, "t").map(textOf).join("").trim());
    }
  }
  return notes;
}

/**
 * Word comments with their replies joined in. Replies are found through commentsExtended.xml,
 * which links a comment's last paragraph to its parent's.
 */
function readComments(files: Record<string, Uint8Array>): { comments: ImportComment[]; ids: Map<string, number>; replies: Set<string> } {
  const comments: ImportComment[] = [];
  const ids = new Map<string, number>();
  const replies = new Set<string>();
  if (!files["word/comments.xml"]) return { comments, ids, replies };
  const all = findAll(parseXml(strFromU8(files["word/comments.xml"])), "comment").map((c) => {
    const paragraphs = findAll(c, "p");
    return {
      wordId: c.attrs.id,
      author: c.attrs.author || "Comment",
      text: paragraphs.map((p) => findAll(p, "t").map(textOf).join("")).join("\n").trim(),
      paraId: paragraphs[paragraphs.length - 1]?.attrs.paraId,
    };
  });
  const parentOf = new Map<string, string>();
  if (files["word/commentsExtended.xml"]) {
    for (const ex of findAll(parseXml(strFromU8(files["word/commentsExtended.xml"])), "commentEx")) {
      if (ex.attrs.paraIdParent) parentOf.set(ex.attrs.paraId, ex.attrs.paraIdParent);
    }
  }
  const byPara = new Map(all.filter((c) => c.paraId).map((c) => [c.paraId!, c]));
  for (const c of all) {
    const parentPara = c.paraId ? parentOf.get(c.paraId) : undefined;
    if (parentPara && byPara.has(parentPara)) { replies.add(c.wordId); continue; }
    if (comments.length >= MAX_COMMENTS) break;
    ids.set(c.wordId, comments.length);
    comments.push({ id: comments.length, author: c.author, text: c.text });
  }
  for (const c of all) {
    if (!replies.has(c.wordId)) continue;
    // Find the top-level comment this reply belongs to, through any chain of replies.
    let para = c.paraId ? parentOf.get(c.paraId) : undefined;
    let parent = para ? byPara.get(para) : undefined;
    while (parent && replies.has(parent.wordId) && parent.paraId) { para = parentOf.get(parent.paraId); parent = para ? byPara.get(para) : undefined; }
    const top = parent ? ids.get(parent.wordId) : undefined;
    if (top !== undefined) comments[top].text += `\n${c.author}: ${c.text}`;
  }
  return { comments, ids, replies };
}

/** Read a Word (.docx) file into blocks, on the device. */
export function parseDocx(data: Uint8Array, fileName: string): Extract<ParsedFile, { kind: "blocks" }> {
  const files = unzipSync(data);
  const document = files["word/document.xml"];
  if (!document) throw new Error("No word/document.xml");
  const styles = readStyles(files["word/styles.xml"] ? strFromU8(files["word/styles.xml"]) : undefined);
  const { comments, ids } = readComments(files);
  const reader = new Reader(styles, ids);
  const body = find(parseXml(strFromU8(document)), "body");
  if (body) reader.body(body);
  const core = files["docProps/core.xml"] ? find(parseXml(strFromU8(files["docProps/core.xml"])), "title") : undefined;
  const title = (core && textOf(core).trim()) || reader.title || titleFromName(fileName);
  // Footnote text goes into the warning, so nothing the author wrote is lost silently.
  const notes = noteTexts(files);
  let n = 0;
  const warnings = reader.warnings().map((w) => w.kind !== "footnote" ? w : {
    ...w,
    detail: w.detail?.split("\n").map((ref) => `${++n}. ${notes.get(ref.slice(1)) ?? ""}`.trim()).join("\n"),
  });
  return { kind: "blocks", title, blocks: reader.blocks, warnings, comments };
}

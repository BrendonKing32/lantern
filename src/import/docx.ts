import { strFromU8, unzipSync } from "fflate";
import type { ImportWarning } from "./plan";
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

  constructor(private styles: Map<string, Style>) {}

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

  /** End the paragraph in progress, as a scene break or a paragraph. */
  private flush() {
    const segments = this.segments;
    this.segments = [];
    const plain = segments.map((s) => s.text).join("");
    if (!plain.trim()) return;
    if (isSceneBreak(plain)) { this.blocks.push({ kind: "break" }); return; }
    this.blocks.push({ kind: "paragraph", markdown: escapeLineStarts(formatSegments(segments)) });
  }

  private page() {
    this.flush();
    this.blocks.push({ kind: "page" });
  }

  body(node: XmlElement) {
    for (const el of elements(node)) {
      if (el.name === "p") this.paragraph(el);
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
      const text = this.segments.map((s) => s.text).join("").replace(/\s+/g, " ").trim();
      this.segments = [];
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
        case "commentRangeStart": this.warn("comment"); break;
        default: break;
      }
    }
  }

  private run(r: XmlElement) {
    const props = child(r, "rPr");
    const italic = on(child(props, "i"));
    const bold = on(child(props, "b"));
    const add = (text: string) => this.segments.push({ text, italic, bold });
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

/** Read a Word (.docx) file into blocks, on the device. */
export function parseDocx(data: Uint8Array, fileName: string): Extract<ParsedFile, { kind: "blocks" }> {
  const files = unzipSync(data);
  const document = files["word/document.xml"];
  if (!document) throw new Error("No word/document.xml");
  const styles = readStyles(files["word/styles.xml"] ? strFromU8(files["word/styles.xml"]) : undefined);
  const reader = new Reader(styles);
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
  return { kind: "blocks", title, blocks: reader.blocks, warnings };
}

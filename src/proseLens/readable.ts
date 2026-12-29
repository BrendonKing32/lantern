const blank = (s: string) => s.replace(/[^\n]/g, " ");

/** ***, ---, ___ or a lone #. */
const SCENE_BREAK = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,}|#+[ \t]*)$/gm;
const HEADING = /^ {0,3}#{1,6}[ \t].*$/gm;

const withoutCodeAndComments = (text: string) =>
  text.replace(/```[\s\S]*?(?:```|$)/g, blank).replace(/<!--[\s\S]*?(?:-->|$)/g, blank);

/** Where each heading and scene break is, in order. */
export function sectionStarts(text: string): number[] {
  const shown = withoutCodeAndComments(text);
  return [...shown.matchAll(SCENE_BREAK), ...shown.matchAll(HEADING)].map((m) => m.index).sort((a, b) => a - b);
}

/**
 * The chapter with what a reader wouldn't read replaced by spaces. It is always the same length,
 * with the same line breaks, so an offset in it is an offset in the chapter.
 */
export function readableText(text: string): string {
  return withoutCodeAndComments(text)
    .replace(SCENE_BREAK, blank)
    .replace(HEADING, blank)
    .replace(/^[ \t>]*(?:\d+[.)]|[-+*])[ \t]/gm, blank)
    .replace(/!\[[^\]\n]*\]\([^)\n]*\)/g, blank)
    // [[Mara|her sister]] reads "her sister"; [[Tom]] reads "Tom".
    .replace(/\[\[([^[\]|\n]+?)(?:\|([^[\]\n]+?))?\]\]/g, (link, name: string, shown?: string) =>
      shown === undefined ? `  ${name}  ` : `${" ".repeat(link.length - shown.length - 2)}${shown}  `)
    .replace(/\[([^\]\n]*)\]\([^)\n]*\)/g, (link, shown: string) => ` ${shown}${" ".repeat(link.length - shown.length - 1)}`)
    .replace(/https?:\/\/\S+/g, blank)
    .replace(/<\/?u>/g, blank)
    .replace(/[*_~`]/g, " ");
}

export interface Word {
  from: number;
  to: number;
  /** As written. */
  text: string;
  /** For comparing: lowercase, with straight apostrophes. */
  plain: string;
}

/** The words of readable text, in order: the same words countWords counts, less any closing quote or dash. */
export function wordsIn(readable: string): Word[] {
  return Array.from(readable.matchAll(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu), (m) => {
    const text = m[0].replace(/['’-]+$/, "");
    return { from: m.index, to: m.index + text.length, text, plain: text.toLowerCase().replace(/’/g, "'") };
  });
}

/** Markup inside a word: [[Mara]]'s, [[ferry]]s, *un*believable. */
const INSIDE_WORD = /^(?:(?:\]\]|[*_~`]+)['’]|\]\]|\*+)$/;

/** The words of a chapter. Markup is read as spaces, so a word with some inside it is put back together. */
export function chapterWords(text: string, readable: string): Word[] {
  const out: Word[] = [];
  for (const word of wordsIn(readable)) {
    const last = out[out.length - 1];
    const between = last && word.from - last.to < 8 ? text.slice(last.to, word.from) : "";
    if (last && INSIDE_WORD.test(between)) {
      const apostrophe = /['’]$/.exec(between)?.[0] ?? "";
      last.text += apostrophe + word.text;
      last.plain += (apostrophe && "'") + word.plain;
      last.to = word.to;
    } else out.push(word);
  }
  return out;
}

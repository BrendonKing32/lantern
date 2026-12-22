const blank = (s: string) => s.replace(/[^\n]/g, " ");

/**
 * The chapter with what a reader wouldn't read replaced by spaces. It is always the same length,
 * with the same line breaks, so an offset in it is an offset in the chapter.
 */
export function readableText(text: string): string {
  return text
    .replace(/```[\s\S]*?(?:```|$)/g, blank)
    .replace(/<!--[\s\S]*?(?:-->|$)/g, blank)
    // Scene breaks: ***, ---, ___ or a lone #.
    .replace(/^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,}|#+[ \t]*)$/gm, blank)
    .replace(/^ {0,3}#{1,6}[ \t].*$/gm, blank)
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

/** The words of readable text, in order. The same words countWords counts. */
export function wordsIn(readable: string): Word[] {
  return Array.from(readable.matchAll(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu), (m) => ({
    from: m.index,
    to: m.index + m[0].length,
    text: m[0],
    plain: m[0].toLowerCase().replace(/’/g, "'"),
  }));
}

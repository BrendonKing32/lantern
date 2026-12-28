import { Lexer } from "marked";
import { normalizeText } from "./scenes";
import { stripLinks } from "./wikilinks";

export interface ChapterJoin {
  text: string;
  /** Where the second chapter's text starts in `text`. */
  secondStart: number;
}

const isBlank = (character: string | undefined) => character !== undefined && /[ \t\r\n]/.test(character);
const newlines = (blank: string) => normalizeText(blank).split("\n").length - 1;

/**
 * Put the second chapter's text after the first's, with `breakLine` between them, or only a blank line
 * when it's null. Blank lines already there count, so only the missing ones are added, and no other
 * character changes. When either text is blank there is nothing to separate, and the other is the result.
 */
export function joinChapterText(first: string, second: string, breakLine: string | null): ChapterJoin {
  if (!second.trim()) return { text: first, secondStart: first.length };
  if (!first.trim()) return { text: second, secondStart: 0 };
  let end = first.length;
  while (isBlank(first[end - 1])) end--;
  let start = 0;
  while (isBlank(second[start])) start++;
  const [tail, lead] = [newlines(first.slice(end)), newlines(second.slice(0, start))];
  const onNewLine = /[\r\n]$/.test(first);
  // The line endings nearest the join.
  const eol = first.match(/\r\n?|\n/g)?.at(-1) ?? /\r\n?|\n/.exec(second)?.[0] ?? "\n";
  const lines = (count: number, least: boolean) => eol.repeat(Math.max(count, least ? 1 : 0));
  const between = breakLine === null
    ? lines(2 - tail - lead, !onNewLine && !lead)
    : `${lines(2 - tail, !onNewLine)}${breakLine}${lines(2 - lead, false)}`;
  return { text: first + between + second, secondStart: first.length + between.length };
}

/** Whether `text` is these two chapters joined in this way, whichever scene break was used. */
export function isJoinedText(text: string, first: string, second: string, separator: "break" | "blank"): boolean {
  if (separator === "blank" || !first.trim() || !second.trim()) return text === joinChapterText(first, second, null).text;
  const breakLine = text.slice(first.length, Math.max(first.length, text.length - second.length)).trim();
  return !!breakLine && text === joinChapterText(first, second, breakLine).text;
}

/** The words of the heading a chapter's text opens with, or null. A lone "#" is a scene break, not a heading. */
export function openingHeading(text: string): string | null {
  const first = new Lexer().lex(normalizeText(text)).find((token) => token.type !== "space");
  return first?.type === "heading" ? stripLinks(first.text).trim() || null : null;
}

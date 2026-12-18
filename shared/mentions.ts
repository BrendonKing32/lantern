// What "mentioned" means for a Story Guide entry, in one place: a novel entry's **Mentioned in**
// counts in the browser, and a series entry's on the Worker, the same way.

import { findLinks, linkKey, stripLinks } from "./wikilinks";

/** How often one chapter mentions an entry: [[links]] to it, and its names in running text. */
export interface MentionCount {
  links: number;
  plain: number;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A counter for these names (an entry's name and other names). It counts:
 * - links: [[…]] links whose target is one of the names, trimmed and ignoring case;
 * - plain: a name in running text outside any [[…]], ignoring case, as a whole word (not next
 *   to a letter or digit), longest names tried first.
 */
export function mentionCounter(names: string[]): (text: string) => MentionCount {
  if (!names.length) return () => ({ links: 0, plain: 0 });
  const wanted = new Set(names.map(linkKey));
  const plainRe = new RegExp(
    `(?<![\\p{L}\\p{N}])(?:${[...names].sort((a, b) => b.length - a.length).map(escapeRe).join("|")})(?![\\p{L}\\p{N}])`,
    "giu",
  );
  return (text) => {
    const links = findLinks(text).filter((l) => wanted.has(linkKey(l.name))).length;
    // Plain mentions: the name in running text, outside any [[link]].
    const prose = stripLinks(text.replace(/\[\[[^[\]\n]*\]\]/g, " "));
    const plain = prose.match(plainRe)?.length ?? 0;
    return { links, plain };
  };
}

/** Links to and plain mentions of any of these names in one text. */
export const countMentions = (text: string, names: string[]): MentionCount => mentionCounter(names)(text);

/** "2 links, 1 unlinked", as a mention list shows a chapter's counts. */
export const mentionSummary = ({ links, plain }: MentionCount) =>
  [links ? `${links} ${links === 1 ? "link" : "links"}` : "", plain ? `${plain} unlinked` : ""].filter(Boolean).join(", ");

// Story Guide names offered as the writer fills in a scene card's POV, Location and Characters.
import { linkKey } from "../shared/wikilinks";
import { BIBLE_KINDS, type BibleKind, type GuideEntry } from "../shared/types";

export const MAX_SUGGESTIONS = 8;
/** Longest name an entry can have, as the Worker cuts them. */
const MAX_ENTRY_NAME = 120;

export interface NameSpan {
  from: number;
  to: number;
  typed: string;
}

/** The name the caret is in: the whole field, or with `many`, the part between two commas. */
export function nameAt(value: string, caret: number, many: boolean): NameSpan {
  if (!many) return { from: 0, to: value.length, typed: value.trim() };
  const from = caret > 0 ? value.lastIndexOf(",", caret - 1) + 1 : 0;
  const comma = value.indexOf(",", caret);
  const to = comma < 0 ? value.length : comma;
  return { from, to, typed: value.slice(from, to).trim() };
}

/** Put a chosen name where the caret's name was, and say where the caret goes: after it. */
export function putName(value: string, { from, to }: NameSpan, name: string): { value: string; caret: number } {
  const before = value.slice(0, from) + (from > 0 ? " " : "") + name;
  return { value: before + value.slice(to), caret: before.length };
}

export interface NameSuggestion {
  entry: GuideEntry;
  /** What goes on the card: the entry's name, or another of its names where that one can't be used. */
  name: string;
}

interface Options {
  entries: GuideEntry[];
  index: Map<string, GuideEntry>;
  value: string;
  caret: number;
  /** The field holds several names, separated by commas. */
  many: boolean;
  /** The kind of entry to put first. */
  first: BibleKind;
}

const fold = (text: string) => linkKey(text).replace(/’/g, "'");

/** Entries with a name that has what's typed at the start of a word. With nothing typed, every entry. */
export function suggestNames({ entries, index, value, caret, many, first }: Options): NameSuggestion[] {
  const span = nameAt(value, caret, many);
  const typed = fold(span.typed);
  const others = many ? (value.slice(0, span.from) + value.slice(span.to)).split(",") : [];
  const used = new Set(others.map((name) => index.get(linkKey(name))).filter(Boolean));
  const kinds = [first, ...BIBLE_KINDS.filter((kind) => kind !== first)];

  const found: (NameSuggestion & { kind: number; start: boolean })[] = [];
  for (const entry of entries) {
    if (used.has(entry)) continue;
    const names = [entry.name, ...entry.aliases];
    const folded = names.map(fold);
    const start = folded.some((name) => name.startsWith(typed));
    if (!start && !folded.some((name) => wordStarts(name, typed))) continue;
    // A name with a comma would read as two, and a novel's entry may have taken a series entry's name.
    const name = names.find((n) => index.get(linkKey(n)) === entry && !(many && n.includes(",")));
    // Nothing to offer when it's already what is typed.
    if (!name || name === span.typed) continue;
    found.push({ entry, name, kind: kinds.indexOf(entry.kind), start });
  }
  return found
    .sort((a, b) => a.kind - b.kind || Number(b.start) - Number(a.start) || a.name.localeCompare(b.name))
    .slice(0, MAX_SUGGESTIONS)
    .map(({ entry, name }) => ({ entry, name }));
}

function wordStarts(name: string, typed: string): boolean {
  for (let at = name.indexOf(typed); at >= 0; at = name.indexOf(typed, at + 1)) {
    if (at === 0 || !/[\p{L}\p{N}]/u.test(name[at - 1])) return true;
  }
  return false;
}

/** Whether an entry could have this name as it is: the guide drops the characters links are made of. */
export const canBeEntry = (name: string) => name.length <= MAX_ENTRY_NAME && !/[[\]|]/.test(name);

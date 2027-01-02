// A style sheet for a copy editor: the book's names, spellings, other words and the writer's own rules, made
// fresh from the book each time (docs/design/style-sheet.md). This makes the sections; Word,
// Markdown and the clipboard each write those out.
//
// What the Story Guide says about anyone is private. `sheetEntries` copies an entry's kind, name
// and other names, and nothing else here sees an entry, so no other field can reach a file.

import type { BibleEntry, BibleKind, ChapterMeta, Dialect, SeriesEntry } from "../../shared/types";
import type { SpellingChoice } from "../../shared/spellings";
import type { HiddenName } from "../../shared/styleSheet";
import { mentionCounter } from "../../shared/mentions";
import { linkKey, stripLinks } from "../../shared/wikilinks";
import { countWords } from "../../shared/wordcount";
import { capitalOf } from "../spellings";
import { parseChapter, plain, type Block, type Book, type Run } from "./model";

type SheetKind = Exclude<BibleKind, "note">;

export const NAME_SECTIONS: { kind: SheetKind; title: string }[] = [
  { kind: "character", title: "People" },
  { kind: "place", title: "Places" },
  { kind: "thing", title: "Things" },
];

/** All a style sheet knows of a Story Guide entry. */
export interface SheetEntry {
  id: string;
  kind: SheetKind;
  /** Its name, then its other names. */
  names: string[];
  fromSeries: boolean;
}

/**
 * The entries whose names can be in the sheet: the novel's own, then its series'. As in [[links]],
 * a name the novel uses is the novel's, so a series entry of the same name isn't listed again.
 */
export function sheetEntries(own: BibleEntry[], series: SeriesEntry[]): SheetEntry[] {
  const pick = (e: BibleEntry | SeriesEntry, fromSeries: boolean): SheetEntry[] =>
    e.kind === "note" ? [] : [{ id: e.id, kind: e.kind, names: [e.name, ...e.aliases], fromSeries }];
  const novel = own.flatMap((e) => pick(e, false));
  const taken = new Set(novel.flatMap((e) => e.names.map(linkKey)));
  return [
    ...novel,
    ...series.flatMap((e) => pick(e, true))
      .filter((e) => !taken.has(linkKey(e.names[0])))
      .map((e) => ({ ...e, names: e.names.filter((n) => !taken.has(linkKey(n))) })),
  ];
}

/** A chapter as this device has it. `text` is null when it can't be read. */
export interface SheetChapter {
  title: string;
  words: number;
  text: string | null;
}

export const sheetChapter = (chapter: Pick<ChapterMeta, "title" | "word_count">, text: string | null): SheetChapter =>
  ({ title: chapter.title, words: text === null ? chapter.word_count : countWords(text), text });

/** Each entry's names in turn, with the number of the first chapter that mentions it, or null. */
export type FirstMentions = Map<string, (number | null)[]>;

/**
 * Where each name first appears, counted as **Mentioned in** counts. `pause` runs between entries,
 * so a long book doesn't hold up the page.
 */
export async function firstMentions(entries: SheetEntry[], chapters: SheetChapter[], pause?: () => Promise<void>): Promise<FirstMentions> {
  const found: FirstMentions = new Map();
  for (const { id, names } of entries) {
    found.set(id, names.map((name) => {
      if (!name.trim()) return null;
      const count = mentionCounter([name]);
      const at = chapters.findIndex(({ text }) => {
        if (text === null) return false;
        const { links, plain: inText } = count(text);
        return links + inText > 0;
      });
      return at < 0 ? null : at;
    }));
    await pause?.();
  }
  return found;
}

/** How the book writes each word, by its lowercase spelling: null in lowercase, or as a name with its capitals. */
export type BookCasing = Map<string, string | null>;

const BOOK_WORD = /[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:['’-][\p{L}\p{M}\p{N}]+)*/gu;
const straight = (text: string) => text.replace(/’/g, "'");

/** Choices are kept in lowercase, so their capitals come from the book. A word it has in lowercase anywhere isn't a name. */
export function bookCasing(chapters: SheetChapter[]): BookCasing {
  const casing: BookCasing = new Map();
  for (const { text } of chapters) {
    const readable = stripLinks(text ?? "");
    for (const { 0: found, index } of readable.matchAll(BOOK_WORD)) {
      const word = straight(found).replace(/'s$/i, "");
      for (const part of new Set([word, ...word.split("-")])) {
        const key = part.toLowerCase();
        if (part === key) casing.set(key, null);
        else if (!casing.has(key) && capitalOf(readable, index + word.indexOf(part), part) === "name") casing.set(key, part);
      }
    }
  }
  return casing;
}

/** One line of **Spellings**: what to write, and what not to. Without `not`, the second is right too. */
export interface SheetSpelling {
  keep: string;
  not?: string;
  or?: string;
}

/** A spelling without the hyphen or space that may be all that two of them differ by. */
const letters = (text: string) => straight(text).toLowerCase().replace(/[-\s]/g, "");

/**
 * The choices made in **Spellings**, in order. One that is about a name left out of the sheet is left
 * out too, unless it's an ordinary word in the book: hiding "the Grey Man" doesn't hide "grey, not gray".
 */
function sheetSpellings(choices: SpellingChoice[], casing: BookCasing, out: string[], shown: string[], collator: Intl.Collator): SheetSpelling[] {
  const forms = (names: string[]) => [...names, ...nameWords(names)].map(letters);
  const hidden = new Set(forms(out));
  for (const form of forms(shown)) hidden.delete(form);
  const guide = new Map(shown.flatMap((name) => straight(name).split(/[^\p{L}\p{M}\p{N}'-]+/u)).map((word) => [word.toLowerCase(), word]));

  const cased = (word: string): string | null => {
    const inBook = casing.get(word);
    if (inBook !== undefined) return inBook ?? word;
    if (guide.has(word)) return guide.get(word)!;
    if (!/[- ]/.test(word)) return null;
    return word.replace(/[^- ]+/g, (part) => cased(part) ?? part);
  };
  const ordinary = (word: string) => casing.get(word) === null;
  /**
   * As the book or the guide writes it. The one it no longer has takes its capital from the other. With
   * either in lowercase the pair isn't a name, whatever Dorian Gray's is.
   */
  const shownAs = (word: string, other: string) =>
    ordinary(word) || ordinary(other) ? word : cased(word) ?? (/^\p{Lu}/u.test(cased(other) ?? "") ? word.replace(/^./u, (first) => first.toUpperCase()) : word);

  return choices
    .filter(({ pair }) => {
      const both = pair.split("\n");
      return !both.some((word) => hidden.has(letters(word))) || both.some(ordinary);
    })
    .map(({ pair, keep }): SheetSpelling => {
      const [a, b] = pair.split("\n");
      if (keep === null) return { keep: shownAs(a, b), or: shownAs(b, a) };
      const other = keep === a ? b : a;
      return { keep: shownAs(keep, other), not: shownAs(other, keep) };
    })
    .sort((x, y) => collator.compare(x.keep, y.keep) || collator.compare(x.not ?? x.or ?? "", y.not ?? y.or ?? ""));
}

/** "grey, not gray", or "cafe or café" when both are right. */
export const spellingLine = ({ keep, not, or }: SheetSpelling) => (not === undefined ? `${keep} or ${or}` : `${keep}, not ${not}`);

export interface SheetName {
  name: string;
  shown: boolean;
}

/** One entry's line, hidden names included, for the writer to tick. */
export interface SheetRow extends SheetName {
  id: string;
  others: SheetName[];
  /** The title of the chapter its ticked names first appear in. */
  first?: string;
}

/** What the writer sees and ticks: every name the sheet could hold. */
export interface SheetPreview {
  names: { title: string; rows: SheetRow[] }[];
  spellings: SheetSpelling[];
  words: string[];
  /** How many of the novel's own entries the book never mentions. */
  unmentioned: number;
}

export interface SheetInput {
  dialect: Dialect;
  entries: SheetEntry[];
  chapters: SheetChapter[];
  found: FirstMentions;
  /** The novel's dictionary words. */
  dictionary: string[];
  /** The choices made in **Spellings**. */
  choices: SpellingChoice[];
  casing: BookCasing;
  hidden: HiddenName[];
}

const locale = (dialect: Dialect) => (dialect === "british" ? "en-GB" : "en-US");

export const isHiddenEntry = (hidden: HiddenName[], id: string) => hidden.includes(id);
const sameAlias = (h: HiddenName, id: string, alias: string) =>
  typeof h !== "string" && h.id === id && linkKey(h.alias) === linkKey(alias);

/** The names left out once one is ticked or unticked. Without `alias`, the whole entry. */
export function withTick(hidden: HiddenName[], on: boolean, id: string, alias?: string): HiddenName[] {
  const rest = hidden.filter((h) => (alias === undefined ? h !== id : !sameAlias(h, id, alias)));
  return on ? rest : [...rest, alias === undefined ? id : { id, alias }];
}

/** A word as it is compared with names: lowercase, with a straight apostrophe and no possessive. */
const wordKey = (word: string) => word.toLowerCase().replace(/’/g, "'").replace(/'s?$/, "");

const nameWords = (names: string[]) =>
  names.flatMap((name) => name.split(/[^\p{L}\p{N}'’-]+/u).flatMap((w) => [w, ...w.split("-")]).filter(Boolean).map(wordKey));

/** What can be in the sheet, in order, with what the writer has left out marked. */
export function previewSheet({ dialect, entries, chapters, found, dictionary, choices, casing, hidden }: SheetInput): SheetPreview {
  const collator = new Intl.Collator(locale(dialect), { numeric: true });
  const unread = chapters.some((c) => c.text === null);
  const mentioned = (e: SheetEntry) => found.get(e.id)?.some((at) => at !== null) ?? false;
  // With a chapter missing, no one can say the book doesn't mention a name, so the novel's own all
  // stay. A series' other names may belong to other books, so those still have to be found.
  const listed = entries.filter((e) => mentioned(e) || (unread && !e.fromSeries));

  const row = (e: SheetEntry): SheetRow => {
    const shown = e.names.map((name, i) => i === 0 || !hidden.some((h) => sameAlias(h, e.id, name)));
    // Only ticked names count: where a hidden one first appears would give it away.
    const firsts = (found.get(e.id) ?? []).filter((at, i): at is number => at !== null && shown[i]);
    return {
      id: e.id,
      name: e.names[0],
      shown: !isHiddenEntry(hidden, e.id),
      others: e.names.slice(1).map((name, i) => ({ name, shown: shown[i + 1] })),
      first: unread || !firsts.length ? undefined : chapters[Math.min(...firsts)].title,
    };
  };
  const names = NAME_SECTIONS.flatMap(({ kind, title }) => {
    const sortKey = (name: string) => (kind === "character" ? name : name.replace(/^(?:the|an?)\s+/i, ""));
    const rows = listed.filter((e) => e.kind === kind).map(row)
      .sort((a, b) => collator.compare(sortKey(a.name), sortKey(b.name)) || collator.compare(a.name, b.name));
    return rows.length ? [{ title, rows }] : [];
  });

  // A hidden name's words stay out too, or the dictionary would give away what was unticked.
  const out = [
    ...entries.filter((e) => isHiddenEntry(hidden, e.id)).flatMap((e) => e.names),
    ...hidden.flatMap((h) => (typeof h === "string" ? [] : [h.alias])),
  ];
  const used = new Set(nameWords([...listed.flatMap((e) => e.names), ...out]));
  const shown = names.flatMap((section) => section.rows).filter((r) => r.shown)
    .flatMap((r) => [r.name, ...r.others.filter((o) => o.shown).map((o) => o.name)]);
  return {
    names,
    spellings: sheetSpellings(choices, casing, out, shown, collator),
    words: [...new Set(dictionary)].filter((w) => !used.has(wordKey(w))).sort(collator.compare),
    unmentioned: unread ? 0 : entries.filter((e) => !e.fromSeries && !mentioned(e)).length,
  };
}

/** One part of the finished sheet, ready for any format. */
export interface SheetSection {
  title: string;
  lines: Run[][];
  /** The writer's own markdown, in **Rules** only. */
  rules?: string[];
}

export interface Sheet {
  title: string;
  dialect: Dialect;
  sections: SheetSection[];
}

/** The finished sheet: what is ticked, without the sections that have nothing in them. */
export function sheetSections({ title, dialect, words, date, preview, rules }: {
  title: string; dialect: Dialect; words: number; date: Date; preview: SheetPreview; rules: string;
}): Sheet {
  const count = `${words.toLocaleString(locale(dialect))} ${words === 1 ? "word" : "words"}`;
  const fact = (label: string, value: string): Run[] => [{ text: `${label}: `, bold: true }, { text: value }];
  const sections: SheetSection[] = [
    {
      title: "General",
      lines: [
        fact("Title", title),
        fact("Spelling", dialect === "british" ? "UK English" : "US English"),
        fact("Length", count),
        fact("Date", new Intl.DateTimeFormat(locale(dialect), { dateStyle: "long" }).format(date)),
      ],
    },
    ...preview.names.map((section) => ({
      title: section.title,
      lines: section.rows.filter((r) => r.shown).map((r): Run[] => {
        const others = r.others.filter((o) => o.shown).map((o) => o.name);
        return [
          { text: r.name, bold: true },
          ...(others.length ? [{ text: `, also ${others.join(", ")}` }] : []),
          ...(r.first === undefined ? [] : [{ text: `. First in “${r.first}”` }]),
        ];
      }),
    })),
    {
      title: "Spellings",
      lines: preview.spellings.map((s): Run[] => [{ text: s.keep, bold: true }, { text: spellingLine(s).slice(s.keep.length) }]),
    },
    { title: "Other words", lines: preview.words.map((w) => [{ text: w }]) },
  ];
  // Each line is a rule of its own, though markdown would run lines together into one paragraph.
  const ruleLines = stripLinks(rules).split(/\r\n?|\n/).map((line) => line.trim()).filter(Boolean);
  if (ruleLines.length) sections.push({ title: "Rules", lines: [], rules: ruleLines });
  return { title: `Style sheet for ${title}`, dialect, sections: sections.filter((s) => s.lines.length || s.rules) };
}

/** One rule as blocks. What markdown would drop or read as a scene break stays as it was typed. */
function ruleBlocks(line: string): Block[] {
  const { blocks } = parseChapter("", line);
  const kept = blocks.filter((b) => b.kind !== "break" && plain(b.runs));
  if (!kept.length) return [{ kind: "para", runs: [{ text: line }] }];
  // Below the sheet's own headings.
  return kept.map((b) => (b.kind === "heading" ? { ...b, level: 2 } : b));
}

const sectionBlocks = (s: SheetSection): Block[] =>
  s.rules ? s.rules.flatMap(ruleBlocks) : s.lines.map((runs) => ({ kind: "para", runs }));

/** The sheet as the Word writer takes it. */
export const sheetBook = (sheet: Sheet): Book => ({
  id: "style-sheet",
  title: sheet.title,
  author: "",
  words: 0,
  layout: "sheet",
  dialect: sheet.dialect,
  chapters: sheet.sections.map((s) => ({ title: s.title, blocks: sectionBlocks(s) })),
});

const escapeMarkdown = (text: string) => text.replace(/[\\`*_[\]<>~]/g, "\\$&");

export function sheetMarkdown(sheet: Sheet): string {
  const line = (runs: Run[]) => runs.map((r) => {
    const text = escapeMarkdown(r.text);
    return r.bold ? text.replace(/^(.*?)(\s*)$/s, "**$1**$2") : text;
  }).join("");
  const isItem = (text: string) => /^(?:[-*+]|\d+[.)])\s/.test(text);
  const parts = sheet.sections.map((s) => {
    const body = s.rules
      ? s.rules.reduce((out, rule, i) => {
        const text = rule.replace(/^#{1,6}(?=\s)/, (marks) => "#".repeat(Math.min(6, marks.length + 2)));
        return `${out}${i ? (isItem(rule) && isItem(s.rules![i - 1]) ? "\n" : "\n\n") : ""}${text}`;
      }, "")
      : s.lines.map((runs) => `- ${line(runs)}`).join("\n");
    return `## ${s.title}\n\n${body}`;
  });
  return `${[`# ${escapeMarkdown(sheet.title)}`, ...parts].join("\n\n")}\n`;
}

/** For the clipboard: plain text with no markdown marks, and HTML that keeps headings and bold. */
export function sheetClipboard(sheet: Sheet, runHtml: (run: Run) => string): { text: string; html: string } {
  const text = [sheet.title];
  const html = [`<h1>${runHtml({ text: sheet.title })}</h1>`];
  for (const s of sheet.sections) {
    const blocks = sectionBlocks(s).filter((b) => b.kind !== "break");
    text.push(`${s.title}\n${blocks.map((b) => plain(b.runs)).join("\n")}`);
    html.push(`<h2>${runHtml({ text: s.title })}</h2>`);
    html.push(...blocks.map((b) => {
      const inner = b.runs.map(runHtml).join("");
      return b.kind === "heading" ? `<h3>${inner}</h3>` : `<p>${inner}</p>`;
    }));
  }
  return { text: text.join("\n\n"), html: html.join("\n") };
}

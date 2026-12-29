// [[Name]] and [[Name|shown text]] links from chapters to story bible entries.

import type { BibleEntry, GuideEntry, SeriesEntry } from "./types";

/** Matches one link. Group 1 is the entry name, group 2 the optional shown text. */
export const WIKILINK = /\[\[([^[\]|\n]+?)(?:\|([^[\]\n]+?))?\]\]/g;

export interface Link {
  name: string;
  shown: string;
  from: number;
  to: number;
}

export function findLinks(text: string): Link[] {
  const out: Link[] = [];
  for (const m of text.matchAll(WIKILINK)) {
    const name = m[1].trim();
    if (!name) continue;
    out.push({ name, shown: (m[2] ?? m[1]).trim(), from: m.index!, to: m.index! + m[0].length });
  }
  return out;
}

/** Whether a span overlaps any of the ordered, non-overlapping links returned by findLinks. */
export function overlapsLink(links: Link[], from: number, to: number): boolean {
  let lo = 0;
  let hi = links.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (links[mid].to <= from) lo = mid + 1;
    else hi = mid;
  }
  return lo < links.length && to > links[lo].from;
}

/** The text a reader should see: [[Mara|her]] becomes "her", [[Mara]] becomes "Mara". */
export const stripLinks = (text: string) => text.replace(WIKILINK, (_m, name: string, shown?: string) => (shown ?? name).trim());

export const linkKey = (name: string) => name.trim().toLowerCase();

/** Every name and alias, lowercased, mapped to its entry. */
export function entryIndex<E extends { name: string; aliases: string[] }>(entries: E[]): Map<string, E> {
  const map = new Map<string, E>();
  for (const e of entries) {
    map.set(linkKey(e.name), e);
    for (const a of e.aliases) if (!map.has(linkKey(a))) map.set(linkKey(a), e);
  }
  return map;
}

/** Lowercased words from the story bible's names and aliases, with straight apostrophes, which checks leave alone. */
export function bibleWords(entries: GuideEntry[]): Set<string> {
  const words = new Set<string>();
  for (const e of entries) {
    for (const name of [e.name, ...e.aliases]) {
      for (const w of name.toLowerCase().replace(/’/g, "'").split(/[^\p{L}\p{N}'’-]+/u)) if (w) words.add(w);
    }
  }
  return words;
}

export const isSeriesEntry = (e: GuideEntry): e is SeriesEntry => "series_id" in e;

/**
 * What a [[link]] in a novel reaches: the novel's own entries first, then its series' guide for
 * any name or alias the novel doesn't use. A novel entry therefore hides a series entry of the
 * same name, on purpose; neither is changed.
 */
export function guideIndex(local: BibleEntry[], series: SeriesEntry[]): Map<string, GuideEntry> {
  const map: Map<string, GuideEntry> = entryIndex<GuideEntry>(local);
  for (const [key, e] of entryIndex(series)) if (!map.has(key)) map.set(key, e);
  return map;
}

/** guideIndex for one mixed list, telling series entries apart by their series_id. */
export const linkIndex = (entries: GuideEntry[]) =>
  guideIndex(entries.filter((e): e is BibleEntry => !isSeriesEntry(e)), entries.filter(isSeriesEntry));

/** Series entries no link can reach, because every name and alias they have is used by a novel entry. */
export function hiddenSeriesEntries(local: BibleEntry[], series: SeriesEntry[]): Set<string> {
  const index = guideIndex(local, series);
  return new Set(series.filter((e) => ![e.name, ...e.aliases].some((n) => index.get(linkKey(n)) === e)).map((e) => e.id));
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Entries a text links to with [[...]] or names in running text (by name or
 * alias, as whole words, ignoring case), in the order they first appear.
 */
export function entriesMentioned(text: string, entries: BibleEntry[]): BibleEntry[] {
  const index = entryIndex(entries);
  const found = new Map<string, { entry: BibleEntry; at: number }>();
  const note = (e: BibleEntry | undefined, at: number) => {
    if (e && (!found.has(e.id) || found.get(e.id)!.at > at)) found.set(e.id, { entry: e, at });
  };
  for (const l of findLinks(text)) note(index.get(linkKey(l.name)), l.from);
  const names = [...index.keys()].filter(Boolean).sort((a, b) => b.length - a.length);
  if (names.length) {
    const re = new RegExp(`(?<![\\p{L}\\p{N}])(?:${names.map(escapeRe).join("|")})(?![\\p{L}\\p{N}])`, "giu");
    for (const m of text.matchAll(re)) note(index.get(m[0].toLowerCase()), m.index!);
  }
  return [...found.values()].sort((a, b) => a.at - b.at).map((f) => f.entry);
}

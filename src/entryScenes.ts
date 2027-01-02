// The scenes a Story Guide entry is in, and what still uses a name it had before it was renamed.
import { cardNames, type NameResolver } from "../shared/sceneNames";
import type { ChapterMeta, SceneMeta } from "../shared/types";
import { findLinks, linkKey } from "../shared/wikilinks";

export interface EntryScene {
  scene: SceneMeta;
  /** The chapter it's in or planned for, or null when it has none. */
  chapter: ChapterMeta | null;
  /** Not in the text yet. */
  planned: boolean;
  /** Named as point of view or among the characters, not only as where it's set. */
  present: boolean;
}

export interface EntryScenes {
  /** Cards with the entry as point of view, others with it among the characters, and cards set there. */
  pov: number;
  more: number;
  set: number;
  /** Every card that names the entry, once: those in the text in reading order, then the rest. */
  scenes: EntryScene[];
}

/** The scene cards that name an entry. `resolve` finds the entry a name on a card means. */
export function entryScenes(entryId: string, scenes: SceneMeta[], chapters: ChapterMeta[], resolve: NameResolver): EntryScenes {
  const order = new Map(chapters.map((chapter, i) => [chapter.id, i]));
  const means = (typed: string) => resolve(typed).entry?.id === entryId;
  const out: EntryScenes = { pov: 0, more: 0, set: 0, scenes: [] };
  for (const scene of scenes) {
    const names = cardNames(scene);
    const pov = means(names.pov);
    const present = !pov && names.characters.some(means);
    const set = means(names.location);
    if (!pov && !present && !set) continue;
    if (pov) out.pov++;
    if (present) out.more++;
    if (set) out.set++;
    out.scenes.push({
      scene,
      chapter: chapters[order.get(scene.chapter_id ?? "") ?? -1] ?? null,
      planned: !scene.in_text || scene.passage_index === null,
      present: pov || present,
    });
  }
  const place = ({ chapter }: EntryScene) => (chapter ? order.get(chapter.id)! : chapters.length);
  const within = ({ scene, planned }: EntryScene) => (planned ? scene.position : scene.passage_index!);
  out.scenes.sort((a, b) => Number(a.planned) - Number(b.planned) || place(a) - place(b) || within(a) - within(b));
  return out;
}

const count = (n: number, one: string) => `${n.toLocaleString()} ${one}${n === 1 ? "" : "s"}`;

/** "Point of view in 12, in 9 more, set here 0". */
export const entryScenesLine = ({ pov, more, set }: EntryScenes) =>
  `Point of view in ${pov.toLocaleString()}, in ${more.toLocaleString()} more, set here ${set.toLocaleString()}`;

/** How many cards have this name in any of their fields. */
export function cardsWithName(scenes: SceneMeta[], name: string): number {
  const key = linkKey(name);
  return scenes.filter((scene) => {
    const { pov, location, characters } = cardNames(scene);
    return [pov, location, ...characters].some((typed) => linkKey(typed) === key);
  }).length;
}

/** How many [[links]] in a text are to this name. */
export const linksToName = (text: string, name: string) =>
  findLinks(text).filter((link) => linkKey(link.name) === linkKey(name)).length;

/** The old names that find no entry now. One that finds another entry, such as the series' own, isn't broken. */
export const lostNames = (names: string[], resolve: NameResolver) => names.filter((name) => !resolve(name).entry);

/** "3 scene cards and 5 links still say “Mara”.", or "" when nothing does. */
export function stillSay(name: string, cards: number, links: number): string {
  const parts = [cards && count(cards, "scene card"), links && count(links, "link")].filter(Boolean);
  return parts.length ? `${parts.join(" and ")} still ${cards + links === 1 ? "says" : "say"} “${name}”.` : "";
}

/** What the Worker keeps: the longest another name can be, and how many an entry can have. */
const MAX_OTHER_NAME = 100;
const MAX_OTHER_NAMES = 30;

/** Why a name can't be kept as another name, or "" when it can. */
export function cannotKeep(name: string, aliases: string[]): string {
  if (name.includes(",")) return "It can't be another name because it has a comma.";
  if (name.length > MAX_OTHER_NAME) return `It can't be another name because it's over ${MAX_OTHER_NAME} characters.`;
  if (aliases.length >= MAX_OTHER_NAMES) return `This entry already has ${MAX_OTHER_NAMES} other names. Remove one to keep it.`;
  return "";
}

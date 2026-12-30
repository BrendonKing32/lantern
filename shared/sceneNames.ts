// The names typed on scene cards, and which Story Guide entry each one means.

import type { GuideEntry, SceneMeta } from "./types";
import { linkKey } from "./wikilinks";

export interface CardNames {
  pov: string;
  location: string;
  characters: string[];
}

/** The names on a card, trimmed. Empty characters and repeats of the same spelling are left out. */
export function cardNames(scene: Pick<SceneMeta, "pov" | "location" | "characters">): CardNames {
  const characters = new Map<string, string>();
  for (const typed of scene.characters.split(",")) {
    const key = linkKey(typed);
    if (key && !characters.has(key)) characters.set(key, typed.trim());
  }
  return { pov: scene.pov.trim(), location: scene.location.trim(), characters: [...characters.values()] };
}

export interface ResolvedName {
  /** The same for every name that means the same entry; the lowercase name when there is no entry. */
  key: string;
  /** The entry's name, or what was typed. */
  name: string;
  entry: GuideEntry | null;
}

export type NameResolver = (typed: string) => ResolvedName;

/** Finds the entry a typed name means, as `[[Name]]` does. Takes the index guideIndex builds. */
export function nameResolver(index: Map<string, GuideEntry>): NameResolver {
  return (typed) => {
    const entry = index.get(linkKey(typed)) ?? null;
    return entry ? { key: entry.id, name: entry.name, entry } : { key: linkKey(typed), name: typed.trim(), entry: null };
  };
}

/** For when there's no guide to look in: names are one only when they're spelled the same. */
export const bySpelling: NameResolver = nameResolver(new Map());

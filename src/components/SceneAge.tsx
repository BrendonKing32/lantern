import { Fragment } from "react";
import { entryAge, formatAge, type Age, type DatedCard } from "../../shared/ages";
import { cardNames, type NameResolver } from "../../shared/sceneNames";
import type { GuideEntry, SceneMeta } from "../../shared/types";

/** An age in words, or "not born yet", which stands out. */
export const AgeText = ({ age, prefix = "" }: { age: Age; prefix?: string }) =>
  age === "not born" ? <span className="not-born">{formatAge(age)}</span> : <>{prefix}{formatAge(age)}</>;

/** How old someone named on a scene card is, after their name: " (26)". Nothing when it can't be worked out. */
export function SceneAge({ entry, scene }: { entry: GuideEntry | null; scene: Pick<SceneMeta, "story_kind" | "story_at"> }) {
  const age = entryAge(entry, scene);
  return age && <> (<AgeText age={age} />)</>;
}

/** A card's characters and their ages, or nothing when no age can be worked out. */
export function CharacterAges({ scene, resolve }: { scene: DatedCard; resolve: NameResolver }) {
  const people = cardNames(scene).characters.map((typed) => ({ typed, entry: resolve(typed).entry }));
  if (!people.some(({ entry }) => entryAge(entry, scene))) return null;
  return <p className="scene-meta">Characters: {people.map(({ typed, entry }, i) =>
    <Fragment key={typed}>{i > 0 && ", "}{typed}<SceneAge entry={entry} scene={scene} /></Fragment>)}</p>;
}

/** The count at the top of a timeline. */
export const unbornLine = (scenes: number) => `${scenes.toLocaleString()} ${scenes === 1 ? "scene" : "scenes"} before someone was born.`;

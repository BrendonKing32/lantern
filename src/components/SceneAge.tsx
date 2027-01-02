import { entryAge, formatAge, type Age } from "../../shared/ages";
import type { GuideEntry, SceneMeta } from "../../shared/types";

/** An age in words, or "not born yet", which stands out. */
export const AgeText = ({ age, prefix = "" }: { age: Age; prefix?: string }) =>
  age === "not born" ? <span className="not-born">{formatAge(age)}</span> : <>{prefix}{formatAge(age)}</>;

/** How old someone named on a scene card is, after their name: " (26)". Nothing when it can't be worked out. */
export function SceneAge({ entry, scene }: { entry: GuideEntry | null; scene: Pick<SceneMeta, "story_kind" | "story_at"> }) {
  const age = entryAge(entry, scene);
  return age && <> (<AgeText age={age} />)</>;
}

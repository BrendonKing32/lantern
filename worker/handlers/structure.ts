import { nameResolver } from "../../shared/sceneNames";
import { measureBook } from "../../shared/structure";
import type { BookStructure } from "../../shared/types";
import type { Env } from "../env";
import { json, type Handler } from "../http";
import { listActs } from "./acts";
import { sceneListing } from "./scenes";
import { storyGuide } from "./seriesGuide";

/**
 * The book measured as it stands, from saved text and scene cards. Shared by the route and the
 * connector so the two never disagree. Like opening Scenes, it can re-match stale cards.
 */
export async function bookStructure(env: Env, projectId: string): Promise<BookStructure> {
  const { listing, chapters } = await sceneListing(env, projectId);
  const [acts, { index }] = await Promise.all([listActs(env, projectId), storyGuide(env, projectId)]);
  return measureBook({ acts, chapters, scenes: listing.scenes, resolve: nameResolver(index) });
}

/** The connector's trimmed copy: no card ids, nothing else per scene or chapter beyond what it needs. */
export function trimStructure(s: BookStructure) {
  return {
    ...s,
    chapters: s.chapters.map(({ id, title, act_id, revision_status, words, length, not_in_text, dialogue_words, scenes }) => ({
      id, title, act_id, revision_status, words, length, not_in_text, dialogue_words,
      scenes: scenes.map(({ passage_index, title, words, length, pov, location, status, dialogue_words }) => ({
        passage_index, title, words, length, pov, location, status, dialogue_words,
      })),
    })),
  };
}

export const getStructure: Handler = async (_req, env, p) => json(await bookStructure(env, p.id));

import { measureBook } from "../../shared/structure";
import { json, type Handler } from "../http";
import { listActs } from "./acts";
import { sceneListing } from "./scenes";

/**
 * The book measured as it stands, for the Book tab of Analytics. Computed from saved
 * text and scene cards on every request; like opening Scenes, it can re-match stale cards.
 */
export const getStructure: Handler = async (_req, env, p) => {
  const { listing, chapters } = await sceneListing(env, p.id);
  const acts = await listActs(env, p.id);
  return json(measureBook({ acts, chapters, scenes: listing.scenes }));
};

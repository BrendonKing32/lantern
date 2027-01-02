import { canKeep, isSpellingPair, MAX_SPELLING_CHOICES, type SpellingChoice } from "../../shared/spellings";
import { requireProject } from "../db";
import type { Env } from "../env";
import { body, HttpError, json, now, type Handler } from "../http";

async function choices(env: Env, projectId: string): Promise<SpellingChoice[]> {
  const { results } = await env.DB.prepare("SELECT pair, keep FROM spelling_choices WHERE project_id = ? ORDER BY pair")
    .bind(projectId)
    .all<SpellingChoice>();
  return results;
}

async function request(req: Request): Promise<{ pair: string; keep?: unknown }> {
  const { pair, keep } = await body<{ pair?: unknown; keep?: unknown }>(req);
  if (!isSpellingPair(pair)) throw new HttpError(400, "That isn't a pair of spellings. Look for spellings again, then choose.");
  return { pair, keep };
}

/** Which of two spellings the writer keeps, for each pair they have decided. */
export const getSpellings: Handler = async (_req, env, p) => {
  await requireProject(env, p.id);
  return json(await choices(env, p.id));
};

/** Keep one of two spellings, or both. Replies with every choice, as removing one does. */
export const putSpelling: Handler = async (req, env, p) => {
  await requireProject(env, p.id);
  const { pair, keep } = await request(req);
  if (!canKeep(pair, keep)) throw new HttpError(400, "Choose one of the two spellings, or both.");
  const others = await env.DB.prepare("SELECT COUNT(*) AS n FROM spelling_choices WHERE project_id = ? AND pair <> ?")
    .bind(p.id, pair)
    .first<number>("n");
  if ((others ?? 0) >= MAX_SPELLING_CHOICES) {
    throw new HttpError(400, `This novel has ${MAX_SPELLING_CHOICES.toLocaleString("en")} decided spellings, the most it can keep. Choose Decide again on some first.`);
  }
  await env.DB.prepare(`INSERT INTO spelling_choices (project_id, pair, keep, created_at) VALUES (?, ?, ?, ?)
    ON CONFLICT (project_id, pair) DO UPDATE SET keep = excluded.keep, created_at = excluded.created_at`)
    .bind(p.id, pair, keep, now())
    .run();
  return json(await choices(env, p.id));
};

/** Leave a pair to be decided again. */
export const deleteSpelling: Handler = async (req, env, p) => {
  await requireProject(env, p.id);
  const { pair } = await request(req);
  await env.DB.prepare("DELETE FROM spelling_choices WHERE project_id = ? AND pair = ?").bind(p.id, pair).run();
  return json(await choices(env, p.id));
};

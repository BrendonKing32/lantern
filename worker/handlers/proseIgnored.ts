import { MAX_GRAMMAR_ENTRIES } from "../../shared/grammarLists";
import { canIgnore, isIgnoringLens, type IgnoringLens, type ProseIgnored } from "../../shared/proseIgnored";
import { requireProject } from "../db";
import type { Env } from "../env";
import { body, HttpError, json, now, type Handler } from "../http";

async function readIgnored(env: Env, projectId: string): Promise<ProseIgnored> {
  const { results } = await env.DB.prepare("SELECT lens, word FROM prose_ignored WHERE project_id = ? ORDER BY word")
    .bind(projectId)
    .all<{ lens: IgnoringLens; word: string }>();
  const lists: ProseIgnored = { filter: [], echoes: [], adverbs: [], dialogue: [], phrases: [] };
  for (const { lens, word } of results) lists[lens]?.push(word);
  return lists;
}

async function entry(req: Request): Promise<{ lens: IgnoringLens; word: string }> {
  const { lens, word } = await body<{ lens?: unknown; word?: unknown }>(req);
  if (!isIgnoringLens(lens)) throw new HttpError(400, "That lens doesn't ignore words");
  if (!canIgnore(lens, word)) {
    throw new HttpError(400, `${JSON.stringify(word ?? null)} isn't a ${lens === "phrases" ? "phrase Habits" : "word a lens"} can ignore`);
  }
  return { lens, word: word.toLowerCase() };
}

/** The words each lens leaves alone in the novel. */
export const getProseIgnored: Handler = async (_req, env, p) => {
  await requireProject(env, p.id);
  return json(await readIgnored(env, p.id));
};

/** Stop a lens marking a word. Ignoring it again changes nothing. Replies with the full lists, as removing does. */
export const addProseIgnored: Handler = async (req, env, p) => {
  await requireProject(env, p.id);
  const { lens, word } = await entry(req);
  const others = await env.DB.prepare("SELECT COUNT(*) AS n FROM prose_ignored WHERE project_id = ? AND lens = ? AND word <> ?")
    .bind(p.id, lens, word)
    .first<number>("n");
  if ((others ?? 0) >= MAX_GRAMMAR_ENTRIES) {
    throw new HttpError(400, `${lens === "phrases" ? "There are too many ignored phrases" : "This lens has too many ignored words"}. Mark some again first.`);
  }
  await env.DB.prepare("INSERT OR IGNORE INTO prose_ignored (project_id, lens, word, created_at) VALUES (?, ?, ?, ?)")
    .bind(p.id, lens, word, now())
    .run();
  return json(await readIgnored(env, p.id));
};

/** Let a lens mark a word again. */
export const removeProseIgnored: Handler = async (req, env, p) => {
  await requireProject(env, p.id);
  const { lens, word } = await entry(req);
  await env.DB.prepare("DELETE FROM prose_ignored WHERE project_id = ? AND lens = ? AND word = ?").bind(p.id, lens, word).run();
  return json(await readIgnored(env, p.id));
};

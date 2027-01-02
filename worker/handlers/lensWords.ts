import { lensWord, MAX_LENS_WORDS, NOT_A_LENS_WORD } from "../../shared/lensWords";
import type { Env } from "../env";
import { body, HttpError, json, now, type Handler } from "../http";

const list = (env: Env) => env.DB.prepare("SELECT word FROM lens_words ORDER BY word");
const reply = (rows: { word: string }[]) => json({ words: rows.map((row) => row.word) });

async function entry(req: Request): Promise<string> {
  const word = lensWord((await body<{ word?: unknown }>(req)).word);
  if (word === null) throw new HttpError(400, NOT_A_LENS_WORD);
  return word;
}

/** The writer's own list for the My words lens. It belongs to no novel. */
export const getLensWords: Handler = async (_req, env) => reply((await list(env).all<{ word: string }>()).results);

/** Put a word or phrase on the list. Adding it again changes nothing. Replies with the whole list, as removing does. */
export const addLensWord: Handler = async (req, env) => {
  const word = await entry(req);
  // Counted as it's added, so two adds at once can't both take the last place.
  const [, after] = await env.DB.batch<{ word: string }>([
    env.DB.prepare("INSERT OR IGNORE INTO lens_words (word, created_at) SELECT ?, ? WHERE (SELECT COUNT(*) FROM lens_words) < ?")
      .bind(word, now(), MAX_LENS_WORDS),
    list(env),
  ]);
  if (!after.results.some((row) => row.word === word)) {
    throw new HttpError(400, `My words is full, at ${MAX_LENS_WORDS}. Remove one first.`);
  }
  return reply(after.results);
};

/** Take a word or phrase off the list. One that isn't there, perhaps removed on another device, is no error. */
export const removeLensWord: Handler = async (req, env) => {
  const word = await entry(req);
  const [, after] = await env.DB.batch<{ word: string }>([
    env.DB.prepare("DELETE FROM lens_words WHERE word = ?").bind(word),
    list(env),
  ]);
  return reply(after.results);
};

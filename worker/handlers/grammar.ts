import {
  isDictionaryWord,
  isIgnoredHash,
  MAX_GRAMMAR_BATCH,
  MAX_GRAMMAR_ENTRIES,
  type GrammarLists,
} from "../../shared/grammarLists";
import { requireProject } from "../db";
import type { Env } from "../env";
import { body, HttpError, json, now, type Handler } from "../http";

async function readLists(env: Env, projectId: string): Promise<GrammarLists> {
  const [words, ignored] = await Promise.all([
    env.DB.prepare("SELECT word FROM grammar_words WHERE project_id = ? ORDER BY word")
      .bind(projectId)
      .all<{ word: string }>(),
    env.DB.prepare("SELECT hash FROM grammar_ignored WHERE project_id = ? ORDER BY hash")
      .bind(projectId)
      .all<{ hash: string }>(),
  ]);
  return { words: words.results.map((r) => r.word), ignored: ignored.results.map((r) => r.hash) };
}

/** The novel's dictionary words and ignored problems. */
export const getGrammarLists: Handler = async (_req, env, p) => {
  await requireProject(env, p.id);
  return json(await readLists(env, p.id));
};

function entries(value: unknown, name: string, valid: (v: unknown) => v is string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new HttpError(400, `${name} must be a list`);
  if (value.length > MAX_GRAMMAR_BATCH) throw new HttpError(400, `At most ${MAX_GRAMMAR_BATCH} ${name} at a time`);
  const bad = value.find((v) => !valid(v));
  if (bad !== undefined) throw new HttpError(400, `${JSON.stringify(bad)} isn't a valid entry for ${name}`);
  return [...new Set(value as string[])];
}

async function count(env: Env, table: "grammar_words" | "grammar_ignored", projectId: string) {
  return (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE project_id = ?`).bind(projectId).first<number>("n")) ?? 0;
}

/**
 * Adds words and ignored problems to the novel. Entries it already has are
 * left as they are, so devices can send what they have without checking first.
 * Replies with the full lists.
 */
export const addGrammarEntries: Handler = async (req, env, p) => {
  await requireProject(env, p.id);
  const b = await body<{ words?: unknown; ignored?: unknown }>(req);
  const words = entries(b.words, "words", isDictionaryWord);
  const ignored = entries(b.ignored, "ignored", isIgnoredHash);
  if (words.length && (await count(env, "grammar_words", p.id)) + words.length > MAX_GRAMMAR_ENTRIES) {
    throw new HttpError(400, "This novel's dictionary is full");
  }
  if (ignored.length && (await count(env, "grammar_ignored", p.id)) + ignored.length > MAX_GRAMMAR_ENTRIES) {
    throw new HttpError(400, "This novel has too many ignored problems");
  }
  const ts = now();
  const statements = [
    ...words.map((w) =>
      env.DB.prepare("INSERT OR IGNORE INTO grammar_words (project_id, word, created_at) VALUES (?, ?, ?)").bind(p.id, w, ts),
    ),
    ...ignored.map((h) =>
      env.DB.prepare("INSERT OR IGNORE INTO grammar_ignored (project_id, hash, created_at) VALUES (?, ?, ?)").bind(p.id, h, ts),
    ),
  ];
  if (statements.length) await env.DB.batch(statements);
  return json(await readLists(env, p.id));
};

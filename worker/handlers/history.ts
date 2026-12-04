import { countWords } from "../../shared/wordcount";
import type { ChapterMeta, Snapshot, SnapshotReason } from "../../shared/types";
import { getChapterRow, chapterKey, MARKDOWN, snapshotKey } from "../db";
import type { Env } from "../env";
import { HttpError, json, newId, now, type Handler } from "../http";

// While someone keeps writing, keep at most one automatic snapshot per window.
const SNAPSHOT_INTERVAL_MS = 10 * 60 * 1000;

/** Where one document's History copies live: its snapshot table and R2 keys. */
export interface SnapshotTarget {
  table: "chapter_snapshots" | "letter_snapshots";
  /** The column naming the document in that table. */
  column: "chapter_id" | "letter_id";
  id: string;
  version: number;
  /** The document's current text in R2. */
  textKey: string;
  /** Where a copy with this id goes in R2. */
  snapshotKey: (snapshotId: string) => string;
}

export const chapterTarget = (row: ChapterMeta): SnapshotTarget => ({
  table: "chapter_snapshots",
  column: "chapter_id",
  id: row.id,
  version: row.version,
  textKey: chapterKey(row.project_id, row.id),
  snapshotKey: (snapshotId) => snapshotKey(row.project_id, row.id, snapshotId),
});

/**
 * Copy a document's current text into its History before it's overwritten.
 * Automatic snapshots are rate-limited; every other reason always keeps a copy.
 * Empty text is never worth keeping. Returns the text it read (or was given).
 */
export async function keepSnapshot(
  env: Env,
  target: SnapshotTarget,
  reason: SnapshotReason,
  contentOverride?: string,
): Promise<{ text: string; snapshotId: string | null }> {
  if (reason === "auto") {
    const last = await env.DB.prepare(
      `SELECT created_at FROM ${target.table} WHERE ${target.column} = ? ORDER BY created_at DESC LIMIT 1`,
    )
      .bind(target.id)
      .first<{ created_at: string }>();
    if (last && Date.now() - Date.parse(last.created_at) < SNAPSHOT_INTERVAL_MS) return { text: "", snapshotId: null };
  }
  const obj = contentOverride === undefined ? await env.BUCKET.get(target.textKey) : null;
  const text = contentOverride ?? (obj ? await obj.text() : "");
  if (!text.trim()) return { text, snapshotId: null };
  const id = newId();
  await env.BUCKET.put(target.snapshotKey(id), text, MARKDOWN);
  await env.DB.prepare(
    `INSERT INTO ${target.table} (id, ${target.column}, version, word_count, reason, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
  )
    .bind(id, target.id, target.version, countWords(text), reason, now())
    .run();
  return { text, snapshotId: id };
}

/**
 * Copy the chapter's current text into its history before it's overwritten.
 * Automatic snapshots are rate-limited; moves, restores, replacements and conflict
 * overwrites always keep a copy. Empty text is never worth keeping.
 */
export async function snapshotBeforeSave(
  env: Env,
  row: ChapterMeta,
  reason: SnapshotReason,
  contentOverride?: string,
): Promise<string> {
  return (await keepSnapshot(env, chapterTarget(row), reason, contentOverride)).text;
}

export const listHistory: Handler = async (_req, env, p) => {
  const row = await getChapterRow(env, p.id);
  const { results } = await env.DB.prepare(
    `SELECT id, version, word_count, reason, created_at FROM chapter_snapshots
      WHERE chapter_id = ? ORDER BY created_at DESC LIMIT 500`,
  )
    .bind(row.id)
    .all<Snapshot>();
  return json(results);
};

export const getSnapshot: Handler = async (_req, env, p) => {
  const row = await getChapterRow(env, p.id);
  const snap = await env.DB.prepare(
    "SELECT id, version, word_count, reason, created_at FROM chapter_snapshots WHERE id = ? AND chapter_id = ?",
  )
    .bind(p.snapshotId, row.id)
    .first<Snapshot>();
  if (!snap) throw new HttpError(404, "That version wasn't found");
  const obj = await env.BUCKET.get(snapshotKey(row.project_id, row.id, snap.id));
  if (!obj) throw new HttpError(404, "That version's text is missing from storage");
  return json({ ...snap, content: await obj.text() });
};

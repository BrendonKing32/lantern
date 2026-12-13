import { isFinished, percentThrough, stopExcerpt } from "../../shared/readingProgress";
import type { ChapterReading } from "../../shared/types";
import { chapterKey, getChapterRow, milestoneKey } from "../db";
import type { Env } from "../env";
import { body, HttpError, json, now, type Handler } from "../http";
import { findActiveShare, ownedShare } from "./sharing";

type ActiveShare = Awaited<ReturnType<typeof findActiveShare>>;

const MAX_READERS = 200;
const REQUESTS_PER_HOUR = 600;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const noContent = () => new Response(null, { status: 204 });

function readerKey(value: unknown): string {
  if (typeof value !== "string" || !UUID.test(value)) throw new HttpError(400, "readerKey must be a UUID");
  return value.toLowerCase();
}

function offset(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) throw new HttpError(400, `${name} must be a whole number`);
  return value;
}

/**
 * The text this link serves for a chapter: a milestone link's copy (including chapters deleted
 * since), or the live chapter. 404 for a chapter the link doesn't serve.
 */
async function servedText(env: Env, share: ActiveShare, chapterId: unknown): Promise<{ id: string; text: string }> {
  if (typeof chapterId !== "string") throw new HttpError(400, "chapterId is required");
  const chapter = share.milestone_id
    ? await env.DB.prepare("SELECT chapter_id AS id FROM milestone_chapters WHERE milestone_id = ? AND chapter_id = ?")
      .bind(share.milestone_id, chapterId).first<{ id: string }>()
    : await env.DB.prepare(
      `SELECT id FROM chapters WHERE id = ? AND project_id = ? AND deleted_at IS NULL
        AND project_id IN (SELECT id FROM projects WHERE deleted_at IS NULL)`,
    ).bind(chapterId, share.project_id).first<{ id: string }>();
  if (!chapter) throw new HttpError(404, "Chapter not found");
  const key = share.milestone_id ? milestoneKey(share.project_id, share.milestone_id, chapter.id) : chapterKey(share.project_id, chapter.id);
  const obj = await env.BUCKET.get(key);
  if (!obj && share.milestone_id) throw new HttpError(404, "Milestone chapter text not found");
  return { id: chapter.id, text: obj ? await obj.text() : "" };
}

/** Progress and stop markers share a limit of 600 requests an hour per link. */
async function countRequest(env: Env, shareId: string) {
  const hour = new Date().toISOString().slice(0, 13);
  const row = await env.DB.prepare(
    `INSERT INTO share_progress_requests (share_id, hour, count) VALUES (?, ?, 1)
     ON CONFLICT (share_id, hour) DO UPDATE SET count = count + 1 RETURNING count`,
  ).bind(shareId, hour).first<{ count: number }>();
  if ((row?.count ?? 0) > REQUESTS_PER_HOUR) {
    throw new HttpError(429, "This review link has had a lot of reading activity. Try again later.");
  }
  // Older hours are only needed for the current limit.
  await env.DB.prepare("DELETE FROM share_progress_requests WHERE share_id = ? AND hour < ?")
    .bind(shareId, new Date(Date.now() - 2 * 3600_000).toISOString().slice(0, 13)).run();
}

// Shared by both endpoints: a new reader key gets the link's next number, and only while
// the link has fewer than 200 readers. Bindings: ?1 share, ?2 reader key.
const READER_NO = `COALESCE(
  (SELECT reader_no FROM share_progress WHERE share_id = ?1 AND reader_key = ?2 LIMIT 1),
  (SELECT COALESCE(MAX(reader_no), 0) + 1 FROM share_progress WHERE share_id = ?1))`;
const READER_ALLOWED = `(EXISTS (SELECT 1 FROM share_progress WHERE share_id = ?1 AND reader_key = ?2)
  OR (SELECT COUNT(DISTINCT reader_key) FROM share_progress WHERE share_id = ?1) < ${MAX_READERS})`;

export const recordProgress: Handler = async (req, env, p) => {
  const share = await findActiveShare(env, p.token);
  const b = await body<{ readerKey?: unknown; chapterId?: unknown; furthest?: unknown }>(req);
  if (!share.track_progress) return noContent();
  const key = readerKey(b.readerKey);
  const furthest = offset(b.furthest, "furthest");
  const chapter = await servedText(env, share, b.chapterId);
  await countRequest(env, share.id);
  const length = chapter.text.length;
  await env.DB.prepare(
    `INSERT INTO share_progress (share_id, reader_key, reader_no, chapter_id, furthest, length, updated_at)
     SELECT ?1, ?2, ${READER_NO}, ?3, ?4, ?5, ?6 WHERE ${READER_ALLOWED}
     ON CONFLICT (share_id, reader_key, chapter_id) DO UPDATE SET
       furthest = MAX(furthest, excluded.furthest), length = excluded.length, updated_at = excluded.updated_at`,
  ).bind(share.id, key, chapter.id, Math.min(furthest, length), length, now()).run(); // over the reader cap, nothing is stored
  return noContent();
};

export const recordStop: Handler = async (req, env, p) => {
  const share = await findActiveShare(env, p.token);
  const b = await body<{ readerKey?: unknown; chapterId?: unknown; offset?: unknown; note?: unknown }>(req);
  // A stop marker is saved even when the link doesn't track progress: the reader chose to send it.
  const key = readerKey(b.readerKey);
  const at = offset(b.offset, "offset");
  if (b.note !== undefined && typeof b.note !== "string") throw new HttpError(400, "The note must be text.");
  const note = typeof b.note === "string" ? b.note.trim() : "";
  if (note.length > 280) throw new HttpError(400, "Keep the reason to 280 characters or fewer.");
  const chapter = await servedText(env, share, b.chapterId);
  await countRequest(env, share.id);
  const length = chapter.text.length;
  const stoppedAt = Math.min(at, length);
  const excerpt = stopExcerpt(chapter.text, stoppedAt);
  // Over the reader cap, nothing is stored. While the link tracks progress, a reader who
  // stopped somewhere has read at least that far.
  await env.DB.prepare(
    `INSERT INTO share_progress (share_id, reader_key, reader_no, chapter_id, furthest, length, stopped_at, stop_excerpt, stop_note, updated_at)
     SELECT ?1, ?2, ${READER_NO}, ?3, ?9, ?4, ?5, ?6, ?7, ?8 WHERE ${READER_ALLOWED}
     ON CONFLICT (share_id, reader_key, chapter_id) DO UPDATE SET
       furthest = MAX(furthest, excluded.furthest), length = excluded.length, stopped_at = excluded.stopped_at, stop_excerpt = excluded.stop_excerpt,
       stop_note = excluded.stop_note, updated_at = excluded.updated_at`,
  ).bind(share.id, key, chapter.id, length, stoppedAt, excerpt, note, now(), share.track_progress ? stoppedAt : 0).run();
  return noContent();
};

export const getShareProgress: Handler = async (_req, env, p, email = "") => {
  const share = await ownedShare(env, p.id, email);
  const chapters = share.milestone_id
    ? await env.DB.prepare("SELECT chapter_id AS id, title FROM milestone_chapters WHERE milestone_id = ? ORDER BY position")
      .bind(share.milestone_id).all<{ id: string; title: string }>()
    : await env.DB.prepare("SELECT id, title FROM chapters WHERE project_id = ? AND deleted_at IS NULL ORDER BY position")
      .bind(share.project_id).all<{ id: string; title: string }>();
  const { results: rows } = await env.DB.prepare(
    `SELECT reader_no, chapter_id, furthest, length, stopped_at, stop_excerpt, stop_note, updated_at
       FROM share_progress WHERE share_id = ? ORDER BY reader_no`,
  ).bind(share.id).all<{
    reader_no: number; chapter_id: string; furthest: number; length: number;
    stopped_at: number | null; stop_excerpt: string; stop_note: string; updated_at: string;
  }>();
  const rowsByChapter = new Map<string, typeof rows>();
  for (const row of rows) {
    const chapterRows = rowsByChapter.get(row.chapter_id);
    if (chapterRows) chapterRows.push(row);
    else rowsByChapter.set(row.chapter_id, [row]);
  }
  const reading: ChapterReading[] = chapters.results.map((chapter) => {
    const mine = rowsByChapter.get(chapter.id) ?? [];
    return {
      id: chapter.id,
      title: chapter.title,
      opened: mine.length,
      finished: mine.filter((row) => isFinished(row.furthest, row.length)).length,
      readers: mine.map((row) => ({ reader_no: row.reader_no, percent: percentThrough(row.furthest, row.length) })),
      stops: mine.filter((row) => row.stopped_at !== null).map((row) => ({
        reader_no: row.reader_no,
        percent: percentThrough(row.stopped_at!, row.length),
        excerpt: row.stop_excerpt,
        note: row.stop_note,
        updated_at: row.updated_at,
      })),
    };
  });
  return json(reading);
};

/** Readers who stopped in a chapter, per active review link, for the editor's Notes panel. */
export const getChapterStops: Handler = async (_req, env, p, email = "") => {
  const chapter = await getChapterRow(env, p.id);
  const { results } = await env.DB.prepare(
    `SELECT shares.id AS share_id, shares.label AS share_label, COUNT(*) AS readers
       FROM share_progress AS progress JOIN project_shares AS shares ON shares.id = progress.share_id
      WHERE progress.chapter_id = ? AND progress.stopped_at IS NOT NULL
        AND shares.project_id = ? AND shares.revoked_at IS NULL AND shares.owner_email = ?
      GROUP BY shares.id ORDER BY shares.created_at, shares.rowid`,
  ).bind(chapter.id, chapter.project_id, email).all();
  return json(results);
};

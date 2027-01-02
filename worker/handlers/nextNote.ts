import { MAX_NEXT_NOTE_CHARS } from "../../shared/nextNote";
import type { NextNote } from "../../shared/types";
import { requireProject } from "../db";
import type { Env } from "../env";
import { body, HttpError, json, now, type Handler } from "../http";

// A note for next time (docs/design/next-time-note.md): one to a novel, and no part of the book.
// Neither route touches the novel's updated_at. The note is private: never log it.

const COLS = "chapter_id, body, updated_at";

/** The novel's note, for the batch that reads the novel. */
export const nextNoteQuery = (env: Env, projectId: string) =>
  env.DB.prepare(`SELECT ${COLS} FROM next_notes WHERE project_id = ?`).bind(projectId);

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new HttpError(400, "Send the note as an object.");
  return value as Record<string, unknown>;
}

const isTime = (value: unknown): value is string =>
  typeof value === "string" && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString() === value;

/** The `updated_at` of the note on the writer's screen, or null for none. */
function parseWas(value: unknown): string | null {
  if (value === null || isTime(value)) return value;
  throw new HttpError(400, "was must be the note's updated_at, or null when there is no note.");
}

const changed = (current: NextNote | null) =>
  new HttpError(409, "This note was changed on another device.", { code: "note_changed", next_note: current });

/**
 * PUT /api/projects/:id/next-note — `{ body, chapterId?, was, leftAt? }`. Without `chapterId` the note
 * keeps the chapter it has. `leftAt` brings back a note just marked done with the time it was left.
 * If another device changed the note since `was`, answers 409 with the note as it is now.
 */
export const saveNextNote: Handler = async (req, env, p) => {
  const b = object(await body<unknown>(req));
  const text = typeof b.body === "string" ? b.body.trim() : "";
  if (!text) throw new HttpError(400, "Write something in the note first.");
  if (text.length > MAX_NEXT_NOTE_CHARS) throw new HttpError(400, `A note can be up to ${MAX_NEXT_NOTE_CHARS} characters. Shorten it and save again.`);
  if (b.chapterId !== undefined && typeof b.chapterId !== "string") throw new HttpError(400, "chapterId must be a chapter's id");
  const chapterId = b.chapterId ?? null;
  const was = parseWas(b.was);
  const time = now();
  if (b.leftAt !== undefined && (was !== null || !isTime(b.leftAt) || b.leftAt > time)) {
    throw new HttpError(400, "leftAt must be a past time, and only for a note being brought back.");
  }
  await requireProject(env, p.id);

  // A chapter that isn't in the novel is left out rather than losing the note.
  const chapter = "(SELECT id FROM chapters WHERE id = ? AND project_id = ?)";
  const saved = was === null
    ? await env.DB.prepare(`INSERT INTO next_notes (project_id, ${COLS})
        SELECT id, ${chapter}, ?, ? FROM projects WHERE id = ? AND deleted_at IS NULL
        ON CONFLICT(project_id) DO NOTHING RETURNING ${COLS}`)
      .bind(chapterId, p.id, text, b.leftAt ?? time, p.id).first<NextNote>()
    : await env.DB.prepare(`UPDATE next_notes SET ${chapterId === null ? "" : `chapter_id = ${chapter}, `}body = ?, updated_at = ?
        WHERE project_id = ? AND updated_at = ? RETURNING ${COLS}`)
      // Always a new time, as the next save is checked against it.
      .bind(...(chapterId === null ? [] : [chapterId, p.id]), text, time > was ? time : new Date(Date.parse(was) + 1).toISOString(), p.id, was)
      .first<NextNote>();
  if (saved) return json(saved);

  await requireProject(env, p.id);
  const current = await nextNoteQuery(env, p.id).first<NextNote>();
  // The same note again, such as a retry after a lost answer, is already saved.
  if (current && current.body === text && (chapterId === null || current.chapter_id === chapterId)) return json(current);
  throw changed(current);
};

/** DELETE /api/projects/:id/next-note — `{ was }`. A note that is already gone counts as deleted. */
export const deleteNextNote: Handler = async (req, env, p) => {
  const was = parseWas(object(await body<unknown>(req)).was);
  await requireProject(env, p.id);
  const deleted = await env.DB.prepare("DELETE FROM next_notes WHERE project_id = ? AND updated_at = ? RETURNING project_id")
    .bind(p.id, was).first();
  if (!deleted) {
    const current = await nextNoteQuery(env, p.id).first<NextNote>();
    if (current) throw changed(current);
  }
  return json({ ok: true });
};

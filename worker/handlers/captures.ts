import { CAPTURE_ID, CAPTURE_KINDS, captureProblem, captureTitle } from "../../shared/captures";
import type { CaptureKind, CaptureResult } from "../../shared/types";
import type { Env } from "../env";
import { body, HttpError, json, newId, now, type Handler } from "../http";
import { assertNameFree } from "./bible";

// Quick capture from the shelf (docs/design/phone-writing.md, Step 2): one
// request makes a whole Story Guide note or unassigned scene card, with a
// receipt in the same D1 batch so a retry after a lost response returns the
// first result instead of making a second copy. No chapter text, word counts
// or daily words are touched.

const MAX_CAPTURE_REQUEST_BYTES = 1024 * 1024;
const REUSED = "This capture was already used for different text. Start a new capture.";

interface Capture {
  captureId: string;
  kind: CaptureKind;
  title: string;
  text: string;
}

function parse(raw: unknown): Capture {
  const b = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  if (typeof b.captureId !== "string" || !CAPTURE_ID.test(b.captureId)) throw new HttpError(400, "captureId must be a UUID");
  if (!CAPTURE_KINDS.includes(b.kind as CaptureKind)) throw new HttpError(400, "kind must be note or scene");
  if (typeof b.title !== "string") throw new HttpError(400, "title must be text");
  if (b.text !== undefined && typeof b.text !== "string") throw new HttpError(400, "text must be text");
  return { captureId: b.captureId.toLowerCase(), kind: b.kind as CaptureKind, title: b.title, text: (b.text as string | undefined) ?? "" };
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The result of an earlier request with this capture id, or null if none landed. */
async function earlier(env: Env, capture: Capture, projectId: string, hash: string): Promise<CaptureResult | null> {
  const row = await env.DB.prepare("SELECT project_id, input_hash, kind, object_id FROM captures WHERE id = ?")
    .bind(capture.captureId)
    .first<{ project_id: string; input_hash: string; kind: CaptureKind; object_id: string }>();
  if (!row) return null;
  if (row.project_id !== projectId || row.input_hash !== hash) throw new HttpError(409, REUSED, { code: "capture_reused" });
  return { kind: row.kind, id: row.object_id };
}

async function requireActiveProject(env: Env, projectId: string) {
  const row = await env.DB.prepare("SELECT archived_at FROM projects WHERE id = ? AND deleted_at IS NULL")
    .bind(projectId)
    .first<{ archived_at: string | null }>();
  if (!row) throw new HttpError(404, "That novel isn't on the shelf. Choose another novel.", { code: "project_missing" });
  if (row.archived_at) {
    throw new HttpError(409, "That novel is archived. Restore it to the shelf, or choose another novel.", { code: "project_archived" });
  }
}

const ACTIVE_PROJECT = "EXISTS (SELECT 1 FROM projects WHERE id = ? AND deleted_at IS NULL AND archived_at IS NULL)";

async function create(env: Env, capture: Capture, projectId: string, hash: string): Promise<CaptureResult> {
  await requireActiveProject(env, projectId);
  const problem = captureProblem(capture.kind, capture.title, capture.text);
  if (problem) throw new HttpError(400, problem.message, { code: "invalid", field: problem.field });
  const title = captureTitle(capture.kind, capture.title);
  const id = newId();
  const ts = now();
  const statements: D1PreparedStatement[] = [];
  if (capture.kind === "note") {
    try {
      await assertNameFree(env, projectId, [title], null);
    } catch (e) {
      if (e instanceof HttpError && e.status === 409) {
        throw new HttpError(409, `${e.message}. Choose another title.`, { code: "name_taken", field: "title" });
      }
      throw e;
    }
    // As a new entry in the Story Guide: no aliases, and the novel's updated time is left alone.
    statements.push(env.DB.prepare(
      `INSERT INTO bible_entries (id, project_id, kind, name, aliases, body, created_at, updated_at)
       SELECT ?, ?, 'note', ?, '[]', ?, ?, ? WHERE ${ACTIVE_PROJECT}`,
    ).bind(id, projectId, title, capture.text, ts, ts, projectId));
  } else {
    // As a new unassigned card from Scenes: planned, at the end of the unassigned cards.
    statements.push(
      env.DB.prepare(
        `INSERT INTO scenes (id, project_id, chapter_id, title, summary, pov, location, status, position, created_at, updated_at)
         SELECT ?, ?, NULL, ?, ?, '', '', 'planned',
           (SELECT COALESCE(MAX(position), -1) + 1 FROM scenes WHERE project_id = ? AND chapter_id IS NULL), ?, ?
         WHERE ${ACTIVE_PROJECT}`,
      ).bind(id, projectId, title, capture.text, projectId, ts, ts, projectId),
      env.DB.prepare(`UPDATE projects SET updated_at = ? WHERE id = ? AND EXISTS (SELECT 1 FROM scenes WHERE id = ?)`)
        .bind(ts, projectId, id),
    );
  }
  const table = capture.kind === "note" ? "bible_entries" : "scenes";
  // The receipt lands only with the object, in the same transaction.
  statements.push(env.DB.prepare(
    `INSERT INTO captures (id, project_id, input_hash, kind, object_id, created_at)
     SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM ${table} WHERE id = ?)`,
  ).bind(capture.captureId, projectId, hash, capture.kind, id, ts, id));

  let results: D1Result[];
  try {
    results = await env.DB.batch(statements);
  } catch (e) {
    // A simultaneous request with this capture id may have landed first and taken the receipt.
    const landed = await earlier(env, capture, projectId, hash);
    if (landed) return landed;
    console.error("capture failed", e);
    throw new HttpError(500, "Lantern couldn't save this capture, so nothing was added. Try again.", { code: "not_saved" });
  }
  if (!results[0].meta.changes) {
    // The novel was archived or deleted after it was checked; nothing was written.
    await requireActiveProject(env, projectId);
    throw new HttpError(409, "That novel changed while saving, so nothing was added. Try again.", { code: "not_saved" });
  }
  return { kind: capture.kind, id };
}

/**
 * POST /api/projects/:id/captures — `{ captureId, kind, title, text }`. Makes the note or card and
 * answers 201 `{ kind, id }`; the same capture again answers 200 with the same result, even if the
 * object has since been edited or deleted. The id with another novel or different text is a 409.
 */
export const createCapture: Handler = async (req, env, p) => {
  const capture = parse(await body<unknown>(req, MAX_CAPTURE_REQUEST_BYTES));
  const hash = await sha256(JSON.stringify([capture.kind, capture.title, capture.text]));
  const done = await earlier(env, capture, p.id, hash);
  if (done) return json(done);
  try {
    return json(await create(env, capture, p.id, hash), 201);
  } catch (e) {
    // A simultaneous request with this id may have landed while this one was checking (its note
    // now holds the name, say): that request's result is this one's.
    if (e instanceof HttpError && (e.extra as { code?: string } | undefined)?.code !== "capture_reused") {
      const landed = await earlier(env, capture, p.id, hash).catch(() => null);
      if (landed) return json(landed);
    }
    throw e;
  }
};

import type { Attachment, AttachmentUsage } from "../../shared/types";
import { attachmentKey, attachmentThumbKey, requireProject } from "../db";
import type { Env } from "../env";
import { body, formData as readFormData, HttpError, json, newId, now, type Handler } from "../http";

const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 1024 * 1024 * 1024;
const MAX_THUMB_BYTES = 300 * 1024;
const MAX_REQUEST_BYTES = MAX_FILE_BYTES + MAX_THUMB_BYTES + 128 * 1024;
const MAX_DIMENSION = 50_000;

interface AttachmentRow extends Omit<Attachment, "kind" | "has_thumb"> {
  has_thumb: number;
}

interface Owner {
  entryId: string | null;
  sceneId: string | null;
}

const ATTACHMENT_COLS = `id, project_id, entry_id, scene_id, name, caption, content_type, bytes,
  width, height, has_thumb, position, created_at, updated_at`;

function toAttachment(row: AttachmentRow): Attachment {
  return {
    ...row,
    kind: row.content_type === "application/pdf" ? "pdf" : "image",
    has_thumb: Boolean(row.has_thumb),
  };
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  for (const unit of units) {
    if (value < 1024 || unit === "GB") {
      return `${Number(value.toFixed(1))} ${unit}`;
    }
    value /= 1024;
  }
  return `${bytes} bytes`;
}

function imageType(bytes: Uint8Array): string | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if ([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((byte, i) => bytes[i] === byte)) return "image/png";
  if (String.fromCharCode(...bytes.slice(0, 6)) === "GIF87a" ||
    String.fromCharCode(...bytes.slice(0, 6)) === "GIF89a") return "image/gif";
  if (String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" &&
    String.fromCharCode(...bytes.slice(8, 12)) === "WEBP") return "image/webp";
  if (String.fromCharCode(...bytes.slice(0, 5)) === "%PDF-") return "application/pdf";
  return null;
}

export function fileType(bytes: Uint8Array): string {
  const type = imageType(bytes);
  if (type) return type;
  if (String.fromCharCode(...bytes.slice(4, 8)) === "ftyp" &&
    ["heic", "heix", "mif1", "msf1"].includes(String.fromCharCode(...bytes.slice(8, 12)))) {
    throw new HttpError(415, "Lantern can't show HEIC photos. Export it as JPEG (on iPhone: Settings › Camera › Formats › Most Compatible) and attach that.");
  }
  throw new HttpError(415, "Lantern attaches images (JPEG, PNG, WebP, GIF) and PDFs.");
}

function dimension(form: FormData, name: string): number {
  const value = form.get(name);
  if (typeof value !== "string" || !/^\d+$/.test(value)) {
    throw new HttpError(400, `${name} must be a whole number from 1 to ${MAX_DIMENSION}`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_DIMENSION) {
    throw new HttpError(400, `${name} must be a whole number from 1 to ${MAX_DIMENSION}`);
  }
  return parsed;
}

function cleanName(value: string): string {
  const last = value.split(/[\\/]/).at(-1) ?? "";
  return last.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim().slice(0, 120) || "Attachment";
}

async function requireOwner(env: Env, projectId: string, owner: Owner): Promise<void> {
  await requireProject(env, projectId);
  const row = owner.entryId
    ? await env.DB.prepare(
      `SELECT b.id FROM bible_entries b WHERE b.id = ? AND b.project_id = ?
        AND b.deleted_at IS NULL AND b.project_id IN (SELECT id FROM projects WHERE deleted_at IS NULL)`,
    ).bind(owner.entryId, projectId).first<{ id: string }>()
    : await env.DB.prepare(
      `SELECT s.id FROM scenes s WHERE s.id = ? AND s.project_id = ?
        AND (s.chapter_id IS NULL OR EXISTS (SELECT 1 FROM chapters c
          WHERE c.id = s.chapter_id AND c.project_id = s.project_id AND c.deleted_at IS NULL))
        AND s.project_id IN (SELECT id FROM projects WHERE deleted_at IS NULL)`,
    ).bind(owner.sceneId, projectId).first<{ id: string }>();
  if (!row) throw new HttpError(404, "Attachment owner not found");
}

function ownerFromForm(form: FormData): Owner {
  const entryValue = form.get("entry_id");
  const sceneValue = form.get("scene_id");
  const entryId = typeof entryValue === "string" && entryValue ? entryValue : null;
  const sceneId = typeof sceneValue === "string" && sceneValue ? sceneValue : null;
  if (!!entryId === !!sceneId) throw new HttpError(400, "Choose exactly one entry_id or scene_id");
  return { entryId, sceneId };
}

function ownerFromBody(input: unknown): Owner {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new HttpError(400, "Choose exactly one entry_id or scene_id");
  }
  const value = input as Record<string, unknown>;
  const entryId = typeof value.entry_id === "string" && value.entry_id ? value.entry_id : null;
  const sceneId = typeof value.scene_id === "string" && value.scene_id ? value.scene_id : null;
  if (!!entryId === !!sceneId) throw new HttpError(400, "Choose exactly one entry_id or scene_id");
  return { entryId, sceneId };
}

async function ownerProjectId(env: Env, owner: Owner): Promise<string> {
  const row = owner.entryId
    ? await env.DB.prepare(
      `SELECT b.project_id FROM bible_entries b WHERE b.id = ? AND b.deleted_at IS NULL
        AND b.project_id IN (SELECT id FROM projects WHERE deleted_at IS NULL)`,
    ).bind(owner.entryId).first<{ project_id: string }>()
    : await env.DB.prepare(
      `SELECT s.project_id FROM scenes s
        WHERE s.id = ? AND s.project_id IN (SELECT id FROM projects WHERE deleted_at IS NULL)
          AND (s.chapter_id IS NULL OR EXISTS (SELECT 1 FROM chapters c
            WHERE c.id = s.chapter_id AND c.project_id = s.project_id AND c.deleted_at IS NULL))`,
    ).bind(owner.sceneId).first<{ project_id: string }>();
  if (!row) throw new HttpError(404, "Attachment owner not found");
  return row.project_id;
}

/**
 * SQL for an attachment (aliased `a`) that can be opened: its novel, and its Story Guide entry
 * or its scene's chapter, aren't in Trash.
 */
export const VISIBLE_ATTACHMENT = `a.project_id IN (SELECT id FROM projects WHERE deleted_at IS NULL)
        AND (a.entry_id IS NULL OR EXISTS (SELECT 1 FROM bible_entries b
          WHERE b.id = a.entry_id AND b.project_id = a.project_id AND b.deleted_at IS NULL))
        AND (a.scene_id IS NULL OR EXISTS (SELECT 1 FROM scenes s
          WHERE s.id = a.scene_id AND s.project_id = a.project_id
            AND (s.chapter_id IS NULL OR EXISTS (SELECT 1 FROM chapters c
              WHERE c.id = s.chapter_id AND c.project_id = s.project_id AND c.deleted_at IS NULL))))`;

async function findAttachment(env: Env, id: string): Promise<Attachment> {
  const row = await env.DB.prepare(
    `SELECT ${ATTACHMENT_COLS} FROM attachments a
      WHERE a.id = ? AND ${VISIBLE_ATTACHMENT}`,
  ).bind(id).first<AttachmentRow>();
  if (!row) throw new HttpError(404, "Attachment not found");
  return toAttachment(row);
}

async function removeObjects(env: Env, projectId: string, id: string): Promise<void> {
  try {
    await env.BUCKET.delete([attachmentKey(projectId, id), attachmentThumbKey(projectId, id)]);
  } catch (error) {
    console.error(`could not delete attachment objects for ${id}`, error);
  }
}

export const listAttachments: Handler = async (_req, env, p) => {
  await requireProject(env, p.id);
  const { results } = await env.DB.prepare(
    `SELECT ${ATTACHMENT_COLS} FROM attachments a
      WHERE a.project_id = ?
        AND (a.entry_id IS NULL OR EXISTS (SELECT 1 FROM bible_entries b
          WHERE b.id = a.entry_id AND b.project_id = a.project_id AND b.deleted_at IS NULL))
        AND (a.scene_id IS NULL OR EXISTS (SELECT 1 FROM scenes s
          WHERE s.id = a.scene_id AND s.project_id = a.project_id
            AND (s.chapter_id IS NULL OR EXISTS (SELECT 1 FROM chapters c
              WHERE c.id = s.chapter_id AND c.project_id = s.project_id AND c.deleted_at IS NULL))))
      ORDER BY a.entry_id, a.scene_id, a.position, a.id`,
  ).bind(p.id).all<AttachmentRow>();
  return json(results.map(toAttachment));
};

export const attachmentUsage: Handler = async (_req, env) => {
  const usage = await env.DB.prepare("SELECT COALESCE(SUM(bytes), 0) AS used FROM attachments")
    .first<{ used: number }>();
  const result: AttachmentUsage = { used: usage?.used ?? 0, limit: MAX_TOTAL_BYTES, per_file: MAX_FILE_BYTES };
  return json(result);
};

export const uploadAttachment: Handler = async (req, env, p) => {
  const form = await readFormData(req, MAX_REQUEST_BYTES);
  const owner = ownerFromForm(form);
  await requireOwner(env, p.id, owner);
  const file = form.get("file");
  if (!(file instanceof File)) throw new HttpError(400, "file is required");
  if (file.size > MAX_FILE_BYTES) {
    throw new HttpError(413, `That file is ${formatBytes(file.size)}. Attachments can be up to 20 MB.`);
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const contentType = fileType(bytes.subarray(0, 16));
  const used = await env.DB.prepare("SELECT COALESCE(SUM(bytes), 0) AS used FROM attachments")
    .first<{ used: number }>();
  const total = used?.used ?? 0;
  if (total + file.size > MAX_TOTAL_BYTES) {
    throw new HttpError(413, `Attachments are using ${formatBytes(total)} of 1 GB. Remove some to make room.`);
  }
  const isImage = contentType.startsWith("image/");
  let thumbBytes: Uint8Array | null = null;
  let thumbType: string | null = null;
  let width: number | null = null;
  let height: number | null = null;
  if (isImage) {
    width = dimension(form, "width");
    height = dimension(form, "height");
    const thumb = form.get("thumb");
    if (thumb !== null && !(thumb instanceof File)) throw new HttpError(400, "thumb must be an image file");
    if (thumb instanceof File) {
      if (thumb.size > MAX_THUMB_BYTES) throw new HttpError(400, "The thumbnail must be no larger than 300 KB");
      thumbType = imageType(new Uint8Array(await thumb.slice(0, 16).arrayBuffer()));
      if (thumbType !== "image/jpeg" && thumbType !== "image/webp") {
        throw new HttpError(400, "The thumbnail must be JPEG or WebP");
      }
      thumbBytes = new Uint8Array(await thumb.arrayBuffer());
    }
  }
  const captionValue = form.get("caption");
  if (captionValue !== null && typeof captionValue !== "string") throw new HttpError(400, "caption must be text");
  const caption = typeof captionValue === "string" ? captionValue.trim() : "";
  if (caption.length > 200) throw new HttpError(400, "caption must be up to 200 characters");
  const name = cleanName(file.name);
  const id = newId();
  const ts = now();
  const positionQuery = owner.entryId
    ? "SELECT COALESCE(MAX(position), -1) + 1 FROM attachments WHERE entry_id = ? AND project_id = ?"
    : "SELECT COALESCE(MAX(position), -1) + 1 FROM attachments WHERE scene_id = ? AND project_id = ?";
  const positionArgs = owner.entryId ? [owner.entryId, p.id] : [owner.sceneId, p.id];
  const ownerGuard = owner.entryId
    ? `EXISTS (SELECT 1 FROM bible_entries WHERE id = ? AND project_id = ? AND deleted_at IS NULL)`
    : `EXISTS (SELECT 1 FROM scenes WHERE id = ? AND project_id = ?)`;
  const ownerId = owner.entryId ?? owner.sceneId;
  try {
    await env.BUCKET.put(attachmentKey(p.id, id), bytes, {
      httpMetadata: { contentType },
      customMetadata: { name },
    });
    if (thumbBytes && thumbType) {
      await env.BUCKET.put(attachmentThumbKey(p.id, id), thumbBytes, {
        httpMetadata: { contentType: thumbType },
        customMetadata: { name },
      });
    }
    const written = await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO attachments
          (id, project_id, entry_id, scene_id, name, caption, content_type, bytes, width, height, has_thumb,
            position, created_at, updated_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (${positionQuery}), ?, ?
         WHERE EXISTS (SELECT 1 FROM projects WHERE id = ? AND deleted_at IS NULL)
           AND ${ownerGuard}
           AND (SELECT COALESCE(SUM(bytes), 0) FROM attachments) + ? <= ?`,
      ).bind(
        id, p.id, owner.entryId, owner.sceneId, name, caption, contentType, bytes.byteLength,
        width, height, thumbBytes ? 1 : 0, ...positionArgs, ts, ts, p.id, ownerId, p.id, bytes.byteLength, MAX_TOTAL_BYTES,
      ),
      env.DB.prepare(
        "UPDATE projects SET updated_at = ? WHERE id = ? AND EXISTS (SELECT 1 FROM attachments WHERE id = ?)",
      ).bind(ts, p.id, id),
    ]);
    if (!written[0].meta.changes) {
      const currentUsage = await env.DB.prepare("SELECT COALESCE(SUM(bytes), 0) AS used FROM attachments")
        .first<{ used: number }>();
      const nowUsed = currentUsage?.used ?? 0;
      if (nowUsed + bytes.byteLength > MAX_TOTAL_BYTES) {
        throw new HttpError(413, `Attachments are using ${formatBytes(nowUsed)} of 1 GB. Remove some to make room.`);
      }
      await requireOwner(env, p.id, owner);
      throw new HttpError(404, "Attachment owner not found");
    }
  } catch (error) {
    await removeObjects(env, p.id, id);
    throw error;
  }
  const row = await env.DB.prepare(`SELECT ${ATTACHMENT_COLS} FROM attachments WHERE id = ?`)
    .bind(id).first<AttachmentRow>();
  if (!row) throw new HttpError(500, "The attachment could not be saved");
  return json(toAttachment(row), 201);
};

function disposition(name: string, mode: "inline" | "attachment"): string {
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (char) =>
    `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${mode}; filename*=UTF-8''${encoded}`;
}

function matchesEtag(value: string | null, etag: string | undefined): boolean {
  if (!value || !etag) return false;
  const target = etag.replace(/^W\//, "");
  return value.split(",").some((candidate) => {
    const trimmed = candidate.trim();
    return trimmed === "*" || trimmed.replace(/^W\//, "") === target;
  });
}

async function serveFile(req: Request, env: Env, attachment: Attachment, thumb: boolean): Promise<Response> {
  if (thumb && !attachment.has_thumb) throw new HttpError(404, "Attachment thumbnail not found");
  const key = thumb
    ? attachmentThumbKey(attachment.project_id, attachment.id)
    : attachmentKey(attachment.project_id, attachment.id);
  const object = await env.BUCKET.get(key);
  if (!object) throw new HttpError(404, "Attachment file not found");
  const contentType = thumb
    ? object.httpMetadata?.contentType ?? "image/jpeg"
    : attachment.content_type;
  const headers = new Headers({
    "content-type": contentType,
    "content-disposition": disposition(attachment.name, !thumb && new URL(req.url).searchParams.get("download") === "1" ? "attachment" : "inline"),
    "x-content-type-options": "nosniff",
    "cache-control": "private, max-age=2592000, immutable",
  });
  if (contentType.startsWith("image/")) headers.set("content-security-policy", "default-src 'none'; sandbox");
  if (object.httpEtag) headers.set("etag", object.httpEtag);
  if (matchesEtag(req.headers.get("if-none-match"), object.httpEtag)) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(object.body, { headers });
}

export const getAttachment: Handler = async (req, env, p) =>
  serveFile(req, env, await findAttachment(env, p.id), false);

export const getAttachmentThumb: Handler = async (req, env, p) =>
  serveFile(req, env, await findAttachment(env, p.id), true);

export const updateAttachment: Handler = async (req, env, p) => {
  const attachment = await findAttachment(env, p.id);
  const input = await body<{ caption?: unknown }>(req);
  if (typeof input.caption !== "string") throw new HttpError(400, "caption must be text");
  const caption = input.caption.trim();
  if (caption.length > 200) throw new HttpError(400, "caption must be up to 200 characters");
  const ts = now();
  await env.DB.prepare("UPDATE attachments SET caption = ?, updated_at = ? WHERE id = ?")
    .bind(caption, ts, attachment.id).run();
  await env.DB.prepare("UPDATE projects SET updated_at = ? WHERE id = ?")
    .bind(ts, attachment.project_id).run();
  const row = await env.DB.prepare(`SELECT ${ATTACHMENT_COLS} FROM attachments WHERE id = ?`)
    .bind(attachment.id).first<AttachmentRow>();
  if (!row) throw new HttpError(404, "Attachment not found");
  return json(toAttachment(row));
};

export const reorderAttachments: Handler = async (req, env) => {
  const input = await body<{ entry_id?: unknown; scene_id?: unknown; ids?: unknown }>(req);
  if (!Array.isArray(input.ids) || !input.ids.every((id) => typeof id === "string") ||
    new Set(input.ids).size !== input.ids.length) {
    throw new HttpError(400, "ids must be a list of attachment IDs");
  }
  const owner = ownerFromBody(input);
  const projectId = await ownerProjectId(env, owner);
  await requireOwner(env, projectId, owner);
  const condition = owner.entryId ? "entry_id = ? AND project_id = ?" : "scene_id = ? AND project_id = ?";
  const ownerId = owner.entryId ?? owner.sceneId;
  const { results } = await env.DB.prepare(`SELECT id FROM attachments WHERE ${condition} ORDER BY position, id`)
    .bind(ownerId, projectId).all<{ id: string }>();
  const current = results.map((row) => row.id);
  const ids = input.ids as string[];
  if (current.length !== ids.length || current.some((id) => !ids.includes(id))) {
    throw new HttpError(409, "The attachments changed. Reload and try again.");
  }
  const statements = ids.map((id, position) =>
    env.DB.prepare(`UPDATE attachments SET position = ? WHERE id = ? AND ${condition}`)
      .bind(position, id, ownerId, projectId));
  statements.push(env.DB.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").bind(now(), projectId));
  await env.DB.batch(statements);
  return json({ ok: true });
};

export const deleteAttachment: Handler = async (_req, env, p) => {
  const attachment = await findAttachment(env, p.id);
  await env.DB.prepare("DELETE FROM attachments WHERE id = ?").bind(attachment.id).run();
  await env.DB.prepare("UPDATE projects SET updated_at = ? WHERE id = ?")
    .bind(now(), attachment.project_id).run();
  await removeObjects(env, attachment.project_id, attachment.id);
  return json({ ok: true });
};

/** R2 deletes at most this many keys in one call. */
const R2_DELETE_LIMIT = 1000;

export async function deleteAttachmentObjects(
  env: Env,
  attachments: Array<{ id: string; project_id: string }>,
): Promise<void> {
  // Each attachment has an original and a thumbnail key; delete them in as few calls as R2 allows.
  const keys = attachments.flatMap((attachment) => [
    attachmentKey(attachment.project_id, attachment.id),
    attachmentThumbKey(attachment.project_id, attachment.id),
  ]);
  for (let index = 0; index < keys.length; index += R2_DELETE_LIMIT) {
    const batch = keys.slice(index, index + R2_DELETE_LIMIT);
    try {
      await env.BUCKET.delete(batch);
    } catch (error) {
      console.error(`could not delete attachment objects for ${batch.length / 2} attachments`, error);
    }
  }
}

export async function sweepAttachmentObjects(env: Env, currentTime = Date.now()): Promise<void> {
  const prefix = "projects/";
  let cursor: string | undefined;
  const candidates: Array<{ key: string; id: string }> = [];
  do {
    const page = await env.BUCKET.list({ prefix, cursor, limit: 1000 });
    for (const object of page.objects) {
      const match = /^projects\/([^/]+)\/attachments\/([^/]+)$/.exec(object.key);
      if (!match || !(object.uploaded instanceof Date) ||
        currentTime - object.uploaded.getTime() <= 24 * 60 * 60 * 1000) continue;
      const id = match[2].endsWith(".thumb") ? match[2].slice(0, -6) : match[2];
      candidates.push({ key: object.key, id });
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  const stale: string[] = [];
  for (let index = 0; index < candidates.length; index += 500) {
    const batch = candidates.slice(index, index + 500);
    const placeholders = batch.map(() => "?").join(", ");
    const { results } = await env.DB.prepare(`SELECT id FROM attachments WHERE id IN (${placeholders})`)
      .bind(...batch.map((candidate) => candidate.id)).all<{ id: string }>();
    const stored = new Set(results.map((row) => row.id));
    stale.push(...batch.filter((candidate) => !stored.has(candidate.id)).map((candidate) => candidate.key));
  }
  for (let index = 0; index < stale.length; index += R2_DELETE_LIMIT) {
    await env.BUCKET.delete(stale.slice(index, index + R2_DELETE_LIMIT));
  }
}

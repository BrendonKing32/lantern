import { DEFAULT_PUBLICATION, MATTER_PAGES, PRINT_TRIMS, type Publication } from "../../shared/types";
import { requireProject } from "../db";
import { body, HttpError, json, type Handler } from "../http";
import type { Env } from "../env";
import { VISIBLE_ATTACHMENT } from "./attachments";

const columns = [...MATTER_PAGES.map((page) => page.id), "author", "series", "language", "trim", "cover_id"] as const;

async function read(env: Env, id: string): Promise<Publication> {
  return await env.DB.prepare(`SELECT ${columns.join(", ")}, version FROM publications WHERE project_id = ?`)
    .bind(id).first<Publication>() ?? { ...DEFAULT_PUBLICATION };
}

export const getPublication: Handler = async (_req, env, p) => {
  await requireProject(env, p.id);
  return json(await read(env, p.id));
};

export const savePublication: Handler = async (req, env, p) => {
  await requireProject(env, p.id);
  const input = await body<unknown>(req);
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new HttpError(400, "Send publication pages and settings as an object.");
  }
  const b = input as Record<string, unknown>;
  for (const { id, label } of MATTER_PAGES) {
    if (typeof b[id] !== "string" || b[id].length > 20_000) {
      throw new HttpError(400, `${label} must be text of at most 20,000 characters.`);
    }
  }
  for (const field of ["author", "series"] as const) {
    if (typeof b[field] !== "string" || b[field].length > 120) {
      throw new HttpError(400, `${field} must be text of at most 120 characters.`);
    }
  }
  if (typeof b.language !== "string" || b.language.length > 80) {
    throw new HttpError(400, "Use a language tag such as en or en-GB.");
  }
  try {
    if (Intl.getCanonicalLocales(b.language).length !== 1) throw new RangeError();
  } catch {
    throw new HttpError(400, "Use a language tag such as en or en-GB.");
  }
  if (!PRINT_TRIMS.some((trim) => trim.id === b.trim)) throw new HttpError(400, "Choose a listed print trim size.");
  if (!Number.isSafeInteger(b.version) || (b.version as number) < 0) {
    throw new HttpError(400, "Send the publication version you read.");
  }
  if (b.cover_id !== null) {
    if (typeof b.cover_id !== "string") throw new HttpError(400, "Choose a cover image or no cover.");
    const cover = await env.DB.prepare(
      `SELECT a.id FROM attachments a WHERE a.id = ? AND a.project_id = ?
       AND a.content_type IN ('image/jpeg', 'image/png') AND ${VISIBLE_ATTACHMENT}`,
    ).bind(b.cover_id, p.id).first();
    // An image whose Story Guide entry or chapter is in Trash can't be opened, so it can't be exported.
    if (!cover) {
      throw new HttpError(400, "Choose a JPEG or PNG attached to this novel for the cover. The selected image may be in Trash with its Story Guide entry or chapter.");
    }
  }
  const values = columns.map((column) => b[column]);
  // The insert and update each claim the read version in one SQL statement.
  const result = b.version === 0
    ? await env.DB.prepare(
      `INSERT INTO publications (project_id, ${columns.join(", ")}, version)
       VALUES (?, ${columns.map(() => "?").join(", ")}, 1) ON CONFLICT(project_id) DO NOTHING`,
    ).bind(p.id, ...values).run()
    : await env.DB.prepare(
      `UPDATE publications SET ${columns.map((column) => `${column} = ?`).join(", ")}, version = version + 1
       WHERE project_id = ? AND version = ?`,
    ).bind(...values, p.id, b.version).run();
  if (!result.meta.changes) {
    throw new HttpError(409, "Publication settings changed on another device. Keep your text, then reopen Export to load that version.");
  }
  return json({ ...Object.fromEntries(columns.map((column) => [column, b[column]])), version: (b.version as number) + 1 });
};

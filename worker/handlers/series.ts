import type { Series } from "../../shared/types";
import { requireProject } from "../db";
import type { Env } from "../env";
import { body, cleanTitle, HttpError, json, newId, now, type Handler } from "../http";

// Series group the writer's novels in an explicit book order. Membership lives in
// series_books, one row per novel, so a novel is in at most one series. A soft-deleted
// novel keeps its row and position: it is hidden here and comes back with them when restored.
// Every change answers with the whole list of series, so the shelf can redraw from it.

export const MAX_SERIES = 200;

async function seriesList(env: Env): Promise<Series[]> {
  const [series, books] = await env.DB.batch([
    env.DB.prepare("SELECT id, title, position, created_at, updated_at FROM series ORDER BY position, created_at"),
    env.DB.prepare(
      `SELECT b.series_id, b.project_id FROM series_books b
         JOIN projects p ON p.id = b.project_id
        WHERE p.deleted_at IS NULL
        ORDER BY b.series_id, b.position`,
    ),
  ]);
  const members = new Map<string, string[]>();
  for (const row of books.results as { series_id: string; project_id: string }[]) {
    const list = members.get(row.series_id) ?? [];
    list.push(row.project_id);
    members.set(row.series_id, list);
  }
  return (series.results as Omit<Series, "project_ids">[]).map((s) => ({ ...s, project_ids: members.get(s.id) ?? [] }));
}

export async function requireSeries(env: Env, id: string): Promise<{ id: string; title: string }> {
  const row = await env.DB.prepare("SELECT id, title FROM series WHERE id = ?").bind(id).first<{ id: string; title: string }>();
  if (!row) throw new HttpError(404, "That series wasn't found. Reload the shelf and try again.");
  return row;
}

function idList(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || !value.every((x) => typeof x === "string")) {
    throw new HttpError(400, `${field} must be an array of ids`);
  }
  return value as string[];
}

const sameSet = (ids: string[], expected: string[]) =>
  ids.length === expected.length && new Set(ids).size === ids.length && expected.every((id) => ids.includes(id));

export const listSeries: Handler = async (_req, env) => json(await seriesList(env));

export const createSeries: Handler = async (req, env) => {
  const b = await body<{ title?: unknown }>(req);
  const title = cleanTitle(b.title, "Untitled series");
  const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM series").first<{ n: number }>();
  if ((count?.n ?? 0) >= MAX_SERIES) throw new HttpError(400, `Lantern keeps up to ${MAX_SERIES} series. Remove one before adding another.`);
  const ts = now();
  await env.DB.prepare(
    `INSERT INTO series (id, title, position, created_at, updated_at)
     SELECT ?, ?, COALESCE(MAX(position), -1) + 1, ?, ? FROM series`,
  ).bind(newId(), title, ts, ts).run();
  return json(await seriesList(env), 201);
};

export const renameSeries: Handler = async (req, env, p) => {
  await requireSeries(env, p.id);
  const b = await body<{ title?: unknown }>(req);
  const title = cleanTitle(b.title, "Untitled series");
  await env.DB.prepare("UPDATE series SET title = ?, updated_at = ? WHERE id = ?").bind(title, now(), p.id).run();
  return json(await seriesList(env));
};

/** Shelf order of the series themselves. Every series must be named once. */
export const reorderSeries: Handler = async (req, env) => {
  const ids = idList((await body<{ ids?: unknown }>(req)).ids, "ids");
  const { results } = await env.DB.prepare("SELECT id FROM series").all<{ id: string }>();
  if (!sameSet(ids, results.map((r) => r.id))) {
    throw new HttpError(409, "The series list is out of date. Reload the shelf and try again.");
  }
  if (ids.length) {
    await env.DB.batch(ids.map((id, i) => env.DB.prepare("UPDATE series SET position = ? WHERE id = ?").bind(i, id)));
  }
  return json(await seriesList(env));
};

/**
 * Book order within one series. The list names every novel the shelf shows in it (archived
 * included). Soft-deleted novels aren't named and keep their own position, so the shown
 * novels are rearranged among the places they already hold.
 */
export const reorderSeriesBooks: Handler = async (req, env, p) => {
  await requireSeries(env, p.id);
  const ids = idList((await body<{ project_ids?: unknown }>(req)).project_ids, "project_ids");
  const { results } = await env.DB.prepare(
    `SELECT b.project_id, b.position FROM series_books b
       JOIN projects p ON p.id = b.project_id
      WHERE b.series_id = ? AND p.deleted_at IS NULL
      ORDER BY b.position`,
  ).bind(p.id).all<{ project_id: string; position: number }>();
  if (!sameSet(ids, results.map((r) => r.project_id))) {
    throw new HttpError(409, "This series has changed. Reload the shelf and try again.");
  }
  const slots = results.map((r) => r.position);
  if (ids.length) {
    await env.DB.batch(ids.map((id, i) =>
      env.DB.prepare("UPDATE series_books SET position = ? WHERE project_id = ? AND series_id = ?").bind(slots[i], id, p.id)));
  }
  return json(await seriesList(env));
};

/**
 * Put a novel in a series, move it to another, or take it out with `series_id: null`.
 * A novel joining or moving goes to the end of the series' book order.
 */
export const setProjectSeries: Handler = async (req, env, p) => {
  await requireProject(env, p.id);
  const b = await body<{ series_id?: unknown }>(req);
  if (b.series_id === null) {
    await env.DB.prepare("DELETE FROM series_books WHERE project_id = ?").bind(p.id).run();
    return json(await seriesList(env));
  }
  if (typeof b.series_id !== "string") throw new HttpError(400, "series_id must be a series id or null");
  await requireSeries(env, b.series_id);
  const current = await env.DB.prepare("SELECT series_id FROM series_books WHERE project_id = ?")
    .bind(p.id).first<{ series_id: string }>();
  if (current?.series_id === b.series_id) return json(await seriesList(env));
  // One statement: the series must still exist, and the novel lands after every book in it,
  // soft-deleted ones included, so no restored novel shares its place.
  const res = await env.DB.prepare(
    `INSERT INTO series_books (project_id, series_id, position, added_at)
     SELECT ?, s.id, (SELECT COALESCE(MAX(position), -1) + 1 FROM series_books WHERE series_id = s.id), ?
       FROM series s WHERE s.id = ?
     ON CONFLICT(project_id) DO UPDATE SET
       series_id = excluded.series_id, position = excluded.position, added_at = excluded.added_at`,
  ).bind(p.id, now(), b.series_id).run();
  if (!res.meta.changes) throw new HttpError(404, "That series wasn't found. Reload the shelf and try again.");
  return json(await seriesList(env));
};

/**
 * Remove a series: its novels leave it and stay on the shelf; the series and its own Story
 * Guide entries are deleted, and with the entries (by cascade) every relationship to them, the
 * series' own and its novels'. Novels, chapters and the novels' own entries are untouched.
 */
export const deleteSeries: Handler = async (_req, env, p) => {
  await requireSeries(env, p.id);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM series_entries WHERE series_id = ?").bind(p.id),
    env.DB.prepare("DELETE FROM series_books WHERE series_id = ?").bind(p.id),
    env.DB.prepare("DELETE FROM series WHERE id = ?").bind(p.id),
  ]);
  return json(await seriesList(env));
};

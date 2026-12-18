import type { NovelSeriesGuide, SeriesEntry } from "../../shared/types";
import { requireProject } from "../db";
import type { Env } from "../env";
import { body, HttpError, json, newId, now, type Handler } from "../http";
import { assertNameFree, newEntryFields, patchedEntryFields, SERIES_GUIDE, toEntry } from "./bible";

// A series' shared Story Guide. Entries have the same kinds, names, aliases and notes as a
// novel's and go through the same cleaning and uniqueness checks, against the series' own
// entries only. A novel in the series reads them as a fallback for its [[links]]: its own
// entries come first, so a novel entry of the same name hides the series one. Neither is
// ever merged into or written over the other.
//
// Series entries are private: no public route, export, check or word count reads them.

const SERIES_ENTRY_COLS = "id, series_id, kind, name, aliases, body, created_at, updated_at";
type SeriesEntryRow = Omit<SeriesEntry, "aliases"> & { aliases: string };

const NO_SERIES = "That series wasn't found. Reload the shelf and try again.";

async function requireSeries(env: Env, id: string): Promise<{ id: string; title: string }> {
  const row = await env.DB.prepare("SELECT id, title FROM series WHERE id = ?").bind(id).first<{ id: string; title: string }>();
  if (!row) throw new HttpError(404, NO_SERIES);
  return row;
}

async function entriesOf(env: Env, seriesId: string): Promise<SeriesEntry[]> {
  const { results } = await env.DB.prepare(
    `SELECT ${SERIES_ENTRY_COLS} FROM series_entries
      WHERE series_id = ? AND deleted_at IS NULL ORDER BY name COLLATE NOCASE`,
  ).bind(seriesId).all<SeriesEntryRow>();
  return results.map(toEntry);
}

export async function requireSeriesEntry(env: Env, id: string): Promise<SeriesEntry> {
  const row = await env.DB.prepare(
    `SELECT ${SERIES_ENTRY_COLS} FROM series_entries
      WHERE id = ? AND deleted_at IS NULL AND series_id IN (SELECT id FROM series)`,
  ).bind(id).first<SeriesEntryRow>();
  if (!row) throw new HttpError(404, "That series entry wasn't found. Reload the series guide and try again.");
  return toEntry(row);
}

export const listSeriesEntries: Handler = async (_req, env, p) => {
  await requireSeries(env, p.id);
  return json(await entriesOf(env, p.id));
};

export const createSeriesEntry: Handler = async (req, env, p) => {
  await requireSeries(env, p.id);
  const { kind, name, aliases, body: text } = newEntryFields(await body(req));
  await assertNameFree(env, p.id, [name, ...aliases], null, SERIES_GUIDE);
  const id = newId();
  const ts = now();
  // The series must still exist when the row lands; removing a series deletes its entries.
  const res = await env.DB.prepare(
    `INSERT INTO series_entries (id, series_id, kind, name, aliases, body, created_at, updated_at)
     SELECT ?, id, ?, ?, ?, ?, ?, ? FROM series WHERE id = ?`,
  ).bind(id, kind, name, JSON.stringify(aliases), text, ts, ts, p.id).run();
  if (!res.meta.changes) throw new HttpError(404, NO_SERIES);
  const entry: SeriesEntry = { id, series_id: p.id, kind, name, aliases, body: text, created_at: ts, updated_at: ts };
  return json(entry, 201);
};

export const updateSeriesEntry: Handler = async (req, env, p) => {
  const entry = await requireSeriesEntry(env, p.id);
  const { kind, name, aliases, body: text, named } = patchedEntryFields(entry, await body(req));
  if (named) await assertNameFree(env, entry.series_id, [name, ...aliases], entry.id, SERIES_GUIDE);
  const ts = now();
  await env.DB.prepare(
    "UPDATE series_entries SET kind = ?, name = ?, aliases = ?, body = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL",
  ).bind(kind, name, JSON.stringify(aliases), text, ts, entry.id).run();
  return json({ ...entry, kind, name, aliases, body: text, updated_at: ts });
};

/** Deleted entries are kept (with deleted_at) like novel entries; links to them show as missing. */
export const deleteSeriesEntry: Handler = async (_req, env, p) => {
  const entry = await requireSeriesEntry(env, p.id);
  await env.DB.prepare("UPDATE series_entries SET deleted_at = ? WHERE id = ?").bind(now(), entry.id).run();
  return json({ ok: true });
};

/**
 * The series guide a novel's links fall back to: whichever series the novel is in now, so a
 * novel that moves into, out of or between series resolves against its new guide at once.
 */
export const novelSeriesGuide: Handler = async (_req, env, p) => {
  await requireProject(env, p.id);
  return json(await seriesGuideOf(env, p.id));
};

/** The series guide behind a novel's links, for a novel already known to exist. The connector reads it too. */
export async function seriesGuideOf(env: Env, projectId: string): Promise<NovelSeriesGuide> {
  const series = await env.DB.prepare(
    "SELECT s.id, s.title FROM series_books b JOIN series s ON s.id = b.series_id WHERE b.project_id = ?",
  ).bind(projectId).first<{ id: string; title: string }>();
  return series ? { series, entries: await entriesOf(env, series.id) } : { series: null, entries: [] };
}

/** The series a live series entry belongs to, or null when the id isn't one. */
export async function seriesOfEntry(env: Env, entryId: string): Promise<{ id: string; title: string } | null> {
  return env.DB.prepare(
    `SELECT s.id, s.title FROM series_entries e JOIN series s ON s.id = e.series_id
      WHERE e.id = ? AND e.deleted_at IS NULL`,
  ).bind(entryId).first<{ id: string; title: string }>();
}

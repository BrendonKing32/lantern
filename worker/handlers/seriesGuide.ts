import type { BibleEntry, NovelSeriesGuide, SeriesEntry } from "../../shared/types";
import { guideIndex } from "../../shared/wikilinks";
import { requireProject } from "../db";
import type { Env } from "../env";
import { body, HttpError, json, newId, now, type Handler } from "../http";
import { assertNameFree, BIBLE_COLS, type BibleRow, newEntryFields, SERIES_GUIDE, toEntry, writeEntryPatch } from "./bible";

// A series' shared Story Guide. Entries have the same kinds, names, aliases and notes as a
// novel's and go through the same cleaning and uniqueness checks, against the series' own
// entries only. A novel in the series reads them as a fallback for its [[links]]: its own
// entries come first, so a novel entry of the same name hides the series one. Neither is
// ever merged into or written over the other.
//
// Series entries are private: no public route, export, check or word count reads them.

const SERIES_ENTRY_COLS = SERIES_GUIDE.cols;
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
  const { kind, name, aliases, body: text, born } = newEntryFields(await body(req));
  await assertNameFree(env, p.id, [name, ...aliases], null, SERIES_GUIDE);
  const id = newId();
  const ts = now();
  // The series must still exist when the row lands; removing a series deletes its entries.
  const res = await env.DB.prepare(
    `INSERT INTO series_entries (id, series_id, kind, name, aliases, body, born, created_at, updated_at)
     SELECT ?, id, ?, ?, ?, ?, ?, ?, ? FROM series WHERE id = ?`,
  ).bind(id, kind, name, JSON.stringify(aliases), text, born, ts, ts, p.id).run();
  if (!res.meta.changes) throw new HttpError(404, NO_SERIES);
  const entry: SeriesEntry = { id, series_id: p.id, kind, name, aliases, body: text, born, created_at: ts, updated_at: ts };
  return json(entry, 201);
};

export const updateSeriesEntry: Handler = async (req, env, p) => {
  const entry = await requireSeriesEntry(env, p.id);
  return json(await writeEntryPatch<SeriesEntry>(env, SERIES_GUIDE, entry.series_id, entry, await body(req)));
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

/**
 * A novel's own Story Guide entries and the series guide its links fall back to, with the index a
 * [[link]] resolves through (novel first, then series), as the app builds it.
 */
export async function storyGuide(env: Env, projectId: string) {
  const { results } = await env.DB.prepare(
    `SELECT ${BIBLE_COLS} FROM bible_entries WHERE project_id = ? AND deleted_at IS NULL`,
  )
    .bind(projectId)
    .all<BibleRow>();
  const local: BibleEntry[] = results.map(toEntry);
  const series = await seriesGuideOf(env, projectId);
  return { local, series, index: guideIndex(local, series.entries) };
}

/** The series a live series entry belongs to, or null when the id isn't one. */
export async function seriesOfEntry(env: Env, entryId: string): Promise<{ id: string; title: string } | null> {
  return env.DB.prepare(
    `SELECT s.id, s.title FROM series_entries e JOIN series s ON s.id = e.series_id
      WHERE e.id = ? AND e.deleted_at IS NULL`,
  ).bind(entryId).first<{ id: string; title: string }>();
}

import { mapConcurrent } from "../shared/concurrency";

/**
 * Every D1 table the nightly backup exports. A table a migration adds belongs here or in
 * EXCLUDED_TABLES; backups.test.ts fails until it is in one of them. A table listed here also
 * needs a DELETE in exportDatabase, children before the tables they reference.
 */
export const TABLES = [
  "projects",
  "acts",
  "chapters",
  "imports",
  "captures",
  "cuts",
  "chapter_snapshots",
  "daily_words",
  "settings",
  "bible_entries",
  "ai_calls",
  "book_checks",
  "chapter_checks",
  "revision_check_done",
  "scenes",
  "project_tasks",
  "attachments",
  "publications",
  "milestones",
  "milestone_chapters",
  "project_shares",
  "share_comments",
  "share_progress",
  "share_progress_requests",
  "margin_notes",
  "claude_changes",
  "claude_drafts",
  "writing_activity",
  "grammar_words",
  "grammar_ignored",
  "prose_ignored",
  "recipients",
  "letters",
  "letter_snapshots",
  "submissions",
  "submission_replies",
  // Rows point at chapters, so they have to be cleared and restored with them.
  "mcp_chapter_creations",
  // Connector retry receipts, so a retry after a restore still returns its first result.
  "mcp_operations",
  "series",
  "series_books",
  "series_entries",
] as const;

/** D1 tables the nightly backup leaves out on purpose, each with the reason. */
export const EXCLUDED_TABLES: Record<string, string> = {
  backup_runs: "Records the backups themselves; restoring an older database keeps this record as it is.",
  lock_settings: "The lock passcode hash; a restore keeps the current passcode rather than bringing back an old one.",
  lock_sessions: "Unlocked device sessions; they belong to the current passcode and expire on their own.",
  offsite_runs: "Records the off-site pushes themselves; restoring an older database keeps this record as it is.",
};

const BACKUP_PREFIX = "backups/";
const RETENTION_DAYS = 30;
const DAY_MS = 86_400_000;

function backupTimestamp(key: string): number | null {
  const id = key.slice(BACKUP_PREFIX.length).split("/", 1)[0];
  const match = /^(\d{4}-\d{2}-\d{2}T)(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/.exec(id);
  if (!match) return null;
  const timestamp = Date.parse(`${match[1]}${match[2]}:${match[3]}:${match[4]}.${match[5]}Z`);
  return Number.isNaN(timestamp) ? null : timestamp;
}

export interface BackupEnv {
  DB: D1Database;
  BUCKET: R2Bucket;
  BACKUPS: R2Bucket;
}

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`;
}

function sqlValue(value: unknown): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Cannot back up a non-finite database number");
    return String(value);
  }
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "boolean") return value ? "1" : "0";
  if (typeof value === "string") return `'${value.replace(/'/g, "''")}'`;
  throw new Error(`Cannot back up database value of type ${typeof value}`);
}

function insertStatements(table: string, rows: Record<string, unknown>[]): string[] {
  return rows.map((row) => {
    const columns = Object.keys(row);
    if (columns.length === 0) throw new Error(`Cannot back up an empty row in ${table}`);
    return `INSERT INTO ${quoteIdentifier(table)} (${columns.map(quoteIdentifier).join(", ")}) VALUES (${columns
      .map((column) => sqlValue(row[column]))
      .join(", ")});`;
  });
}

interface DatabaseExport {
  sql: string;
  chapterCount: number;
  attachmentCount: number;
}

// D1 runs a batch as one transaction, so every table is read from the same state.
async function exportDatabase(env: BackupEnv): Promise<DatabaseExport> {
  const statements = await env.DB.batch(
    TABLES.map((table) => env.DB.prepare(`SELECT * FROM ${table}`)),
  );
  const rows = new Map(
    TABLES.map((table, index) => [
      table,
      (statements[index].results ?? []) as Record<string, unknown>[],
    ]),
  );

  const sql = [
    "-- Lantern D1 backup. Restore only after downloading and reviewing this file.",
    "DELETE FROM \"series_entries\";",
    "DELETE FROM \"series_books\";",
    "DELETE FROM \"series\";",
    "DELETE FROM \"mcp_operations\";",
    "DELETE FROM \"mcp_chapter_creations\";",
    "DELETE FROM \"submission_replies\";",
    "DELETE FROM \"submissions\";",
    "DELETE FROM \"letter_snapshots\";",
    "DELETE FROM \"letters\";",
    "DELETE FROM \"recipients\";",
    "DELETE FROM \"prose_ignored\";",
    "DELETE FROM \"grammar_ignored\";",
    "DELETE FROM \"grammar_words\";",
    "DELETE FROM \"writing_activity\";",
    "DELETE FROM \"claude_drafts\";",
    "DELETE FROM \"claude_changes\";",
    "DELETE FROM \"book_checks\";",
    "DELETE FROM \"revision_check_done\";",
    "DELETE FROM \"chapter_checks\";",
    "DELETE FROM \"publications\";",
    "DELETE FROM \"attachments\";",
    "DELETE FROM \"project_tasks\";",
    "DELETE FROM \"scenes\";",
    "DELETE FROM \"share_progress_requests\";",
    "DELETE FROM \"share_progress\";",
    "DELETE FROM \"margin_notes\";",
    "DELETE FROM \"share_comments\";",
    "DELETE FROM \"project_shares\";",
    "DELETE FROM \"milestone_chapters\";",
    "DELETE FROM \"milestones\";",
    "DELETE FROM \"ai_calls\";",
    "DELETE FROM \"bible_entries\";",
    "DELETE FROM \"daily_words\";",
    "DELETE FROM \"chapter_snapshots\";",
    "DELETE FROM \"imports\";",
    "DELETE FROM \"captures\";",
    "DELETE FROM \"cuts\";",
    "DELETE FROM \"chapters\";",
    "DELETE FROM \"acts\";",
    "DELETE FROM \"projects\";",
    "DELETE FROM \"settings\";",
    ...TABLES.flatMap((table) => insertStatements(table, rows.get(table) ?? [])),
    "",
  ].join("\n");
  return {
    sql,
    chapterCount: rows.get("chapters")?.length ?? 0,
    attachmentCount: rows.get("attachments")?.length ?? 0,
  };
}

async function listObjects(bucket: R2Bucket): Promise<R2Object[]> {
  const objects: R2Object[] = [];
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ cursor, limit: 1000 });
    objects.push(...page.objects);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return objects;
}

async function listKeys(bucket: R2Bucket): Promise<string[]> {
  return (await listObjects(bucket)).map((object) => object.key);
}

// R2 gives every upload a new version, so equal versions mean an object is unchanged.
function objectVersions(objects: R2Object[]): Map<string, string> {
  return new Map(objects.map((object) => [object.key, object.version]));
}

function sameVersions(a: Map<string, string>, b: Map<string, string>): boolean {
  return a.size === b.size && [...a].every(([key, version]) => b.get(key) === version);
}

class ConcurrentChangeError extends Error {
  constructor(what: string) {
    super(`${what} changed during backup; this incomplete backup will not be marked ready`);
  }
}

async function copyManuscripts(env: BackupEnv, backupId: string): Promise<Map<string, string>> {
  const versions = objectVersions(await listObjects(env.BUCKET));
  await mapConcurrent([...versions], 8, async ([key, version]) => {
    const object = await env.BUCKET.get(key);
    if (!object) throw new ConcurrentChangeError(`Manuscript object ${key}`);
    if (!object.body) throw new Error(`Could not read manuscript object ${key}`);
    if (object.version !== version) throw new ConcurrentChangeError(`Manuscript object ${key}`);
    await env.BACKUPS.put(`${BACKUP_PREFIX}${backupId}/r2/${key}`, object.body, {
      httpMetadata: object.httpMetadata,
      customMetadata: object.customMetadata,
    });
  });
  return versions;
}

async function deleteExpiredBackups(bucket: R2Bucket, now: Date): Promise<void> {
  const cutoff = now.getTime() - RETENTION_DAYS * DAY_MS;
  const expired: string[] = [];
  for (const key of await listKeys(bucket)) {
    const timestamp = backupTimestamp(key);
    if (timestamp !== null && timestamp < cutoff) expired.push(key);
  }
  for (let i = 0; i < expired.length; i += 1000) {
    await bucket.delete(expired.slice(i, i + 1000));
  }
}

export interface BackupResult {
  objectCount: number;
  chapterCount: number;
}

export const backupIdFor = (started: Date) => started.toISOString().replace(/[:.]/g, "-");

export async function createBackup(env: BackupEnv, started = new Date()): Promise<BackupResult> {
  const backupId = backupIdFor(started);
  const prefix = `${BACKUP_PREFIX}${backupId}/`;
  // Snapshot protocol: export D1, copy R2, then export D1 and list R2 again. If the
  // database export is identical and every object kept the version that was copied,
  // the database and objects existed together at the moment of the second export.
  const database = await exportDatabase(env);
  const copied = await copyManuscripts(env, backupId);
  const databaseAfter = await exportDatabase(env);
  if (databaseAfter.sql !== database.sql) throw new ConcurrentChangeError("The database");
  if (!sameVersions(copied, objectVersions(await listObjects(env.BUCKET)))) {
    throw new ConcurrentChangeError("Manuscript storage");
  }
  const objects = [...copied.keys()];

  await env.BACKUPS.put(`${prefix}database.sql`, database.sql, {
    httpMetadata: { contentType: "application/sql; charset=utf-8" },
  });
  await env.BACKUPS.put(`${prefix}r2-objects.json`, JSON.stringify(objects), {
    httpMetadata: { contentType: "application/json; charset=utf-8" },
  });
  await env.BACKUPS.put(
    `${prefix}manifest.json`,
    JSON.stringify({
      format: 1,
      created_at: started.toISOString(),
      retention_days: RETENTION_DAYS,
      database_file: `${prefix}database.sql`,
      r2_objects_file: `${prefix}r2-objects.json`,
      r2_object_count: objects.length,
      chapter_count: database.chapterCount,
      attachment_count: database.attachmentCount,
    }),
    { httpMetadata: { contentType: "application/json; charset=utf-8" } },
  );
  await deleteExpiredBackups(env.BACKUPS, started);
  return { objectCount: objects.length, chapterCount: database.chapterCount };
}

// ---------- restore ----------

export const BACKUP_ID = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/;

export interface BackupContents {
  id: string;
  created_at: string;
  chapter_count: number;
  attachment_count: number;
  /** Every manuscript object the backup holds, in the order it lists them. */
  keys: string[];
}

export class BackupUnreadableError extends Error {}

/** Objects a restore copies at once; Workers allow six open connections per request. */
const RESTORES_AT_ONCE = 6;

// Keys come from the backup's own list, but a restore writes to the live bucket, so only
// keys shaped like Lantern's own (under projects/, no empty or dot segments) are accepted.
export function restorableKey(key: unknown): key is string {
  return typeof key === "string" && key.startsWith("projects/") &&
    key.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

/** A complete backup's contents, or null when there is no complete backup with that id. */
export async function readBackup(bucket: R2Bucket, id: string): Promise<BackupContents | null> {
  if (!BACKUP_ID.test(id)) return null;
  const prefix = `${BACKUP_PREFIX}${id}/`;
  const manifestObject = await bucket.get(`${prefix}manifest.json`);
  if (!manifestObject) return null;
  const manifest = JSON.parse(await manifestObject.text()) as Record<string, unknown>;
  const listObject = await bucket.get(`${prefix}r2-objects.json`);
  if (!listObject) throw new BackupUnreadableError(`Backup ${id} has a manifest but no object list.`);
  const keys: unknown = JSON.parse(await listObject.text());
  if (!Array.isArray(keys) || !keys.every(restorableKey)) {
    throw new BackupUnreadableError(`Backup ${id} lists an object Lantern doesn't restore.`);
  }
  if (keys.length !== manifest.r2_object_count) {
    throw new BackupUnreadableError(`Backup ${id} lists ${keys.length} objects but its manifest says ${String(manifest.r2_object_count)}.`);
  }
  return {
    id,
    created_at: String(manifest.created_at),
    chapter_count: Number(manifest.chapter_count ?? 0),
    attachment_count: Number(manifest.attachment_count ?? 0),
    keys,
  };
}

/**
 * Copy part of a backup's manuscript objects back into the live bucket, metadata and all
 * (chapter versions, content types, attachment names), overwriting what's there. Objects the
 * backup doesn't hold are left alone. Restoring the same part twice gives the same result.
 */
export async function restoreObjects(env: BackupEnv, backup: BackupContents, offset: number, limit: number): Promise<number> {
  const keys = backup.keys.slice(offset, offset + limit);
  const source = (key: string) => `${BACKUP_PREFIX}${backup.id}/r2/${key}`;
  const missing = (key: string) => new BackupUnreadableError(`Backup ${backup.id} is missing ${key}.`);
  // Copies overlap, so check the whole batch first: a missing object stops it before anything
  // in it is written, and the first missing key in backup order is the one reported.
  const found = await mapConcurrent(keys, RESTORES_AT_ONCE, (key) => env.BACKUPS.head(source(key)));
  const absent = keys.findIndex((_, index) => !found[index]);
  if (absent >= 0) throw missing(keys[absent]);
  await mapConcurrent(keys, RESTORES_AT_ONCE, async (key) => {
    const object = await env.BACKUPS.get(source(key));
    if (!object?.body) throw missing(key);
    await env.BUCKET.put(key, object.body, {
      httpMetadata: object.httpMetadata,
      customMetadata: object.customMetadata,
    });
  });
  return keys.length;
}

/**
 * The nightly backup, with its outcome recorded in `backup_runs` for the shelf. The record is
 * written after the run, so it never changes the database while the backup compares exports.
 * A failed run is recorded and then rethrown, so it still shows as a failed cron invocation.
 */
export async function runScheduledBackup(env: BackupEnv, started = new Date()): Promise<void> {
  let result: BackupResult | null = null;
  let failure: unknown = null;
  try {
    result = await createBackup(env, started);
  } catch (e) {
    failure = e;
  }
  try {
    await recordBackupRun(env.DB, started, new Date(), result, failure);
  } catch (e) {
    console.error("couldn't record the backup run", e);
  }
  if (failure) throw failure;
}

async function recordBackupRun(
  db: D1Database,
  started: Date,
  finished: Date,
  result: BackupResult | null,
  failure: unknown,
): Promise<void> {
  const reason = result ? null : failure instanceof ConcurrentChangeError ? "changed" : "failed";
  const cutoff = new Date(started.getTime() - RETENTION_DAYS * DAY_MS).toISOString();
  await db.batch([
    db.prepare(
      `INSERT OR REPLACE INTO backup_runs (id, started_at, finished_at, complete, reason, object_count, chapter_count)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      backupIdFor(started),
      started.toISOString(),
      finished.toISOString(),
      result ? 1 : 0,
      reason,
      result?.objectCount ?? null,
      result?.chapterCount ?? null,
    ),
    // Keep a month of runs, and always the latest complete one, however old.
    db.prepare(
      `DELETE FROM backup_runs WHERE started_at < ?
         AND id NOT IN (SELECT id FROM backup_runs WHERE complete = 1 ORDER BY started_at DESC LIMIT 1)`,
    ).bind(cutoff),
  ]);
}

import { mapConcurrent } from "../shared/concurrency";

const TABLES = [
  "projects",
  "acts",
  "chapters",
  "imports",
  "chapter_snapshots",
  "daily_words",
  "settings",
  "bible_entries",
  "ai_calls",
  "book_checks",
  "scenes",
  "attachments",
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
  "recipients",
  "letters",
  "letter_snapshots",
  "submissions",
  "submission_replies",
] as const;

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

function insertStatement(table: string, row: Record<string, unknown>): string {
  const columns = Object.keys(row);
  if (columns.length === 0) throw new Error(`Cannot back up an empty row in ${table}`);
  return `INSERT INTO ${quoteIdentifier(table)} (${columns.map(quoteIdentifier).join(", ")}) VALUES (${columns
    .map((column) => sqlValue(row[column]))
    .join(", ")});`;
}

interface DatabaseExport {
  body: ReadableStream<Uint8Array>;
  chapterCount: number;
  attachmentCount: number;
}

// D1 runs a batch as one transaction, so every table is read from the same state.
async function exportDatabase(env: BackupEnv): Promise<DatabaseExport> {
  const statements = await env.DB.batch(
    TABLES.map((table) => env.DB.prepare(`SELECT * FROM ${table}`)),
  );
  const rows = statements.map((statement) => (statement.results ?? []) as Record<string, unknown>[]);
  const chapterCount = rows[TABLES.indexOf("chapters")].length;
  const attachmentCount = rows[TABLES.indexOf("attachments")].length;
  const prelude = [
    "-- Lantern D1 backup. Restore only after downloading and reviewing this file.",
    "DELETE FROM \"submission_replies\";",
    "DELETE FROM \"submissions\";",
    "DELETE FROM \"letter_snapshots\";",
    "DELETE FROM \"letters\";",
    "DELETE FROM \"recipients\";",
    "DELETE FROM \"grammar_ignored\";",
    "DELETE FROM \"grammar_words\";",
    "DELETE FROM \"writing_activity\";",
    "DELETE FROM \"claude_drafts\";",
    "DELETE FROM \"claude_changes\";",
    "DELETE FROM \"book_checks\";",
    "DELETE FROM \"attachments\";",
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
    "DELETE FROM \"chapters\";",
    "DELETE FROM \"acts\";",
    "DELETE FROM \"projects\";",
    "DELETE FROM \"settings\";",
  ].join("\n") + "\n";
  const encoder = new TextEncoder();
  let preludePending = true;
  let tableIndex = 0;
  let rowIndex = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (preludePending) {
        preludePending = false;
        controller.enqueue(encoder.encode(prelude));
        return;
      }
      while (tableIndex < TABLES.length) {
        const tableRows = rows[tableIndex];
        if (rowIndex < tableRows.length) {
          controller.enqueue(encoder.encode(`${insertStatement(TABLES[tableIndex], tableRows[rowIndex++])}\n`));
          return;
        }
        tableRows.length = 0;
        tableIndex++;
        rowIndex = 0;
      }
      controller.enqueue(encoder.encode("\n"));
      controller.close();
    },
  });
  return {
    body,
    chapterCount,
    attachmentCount,
  };
}

async function sameStream(a: ReadableStream<Uint8Array>, b: ReadableStream<Uint8Array>): Promise<boolean> {
  const left = a.getReader();
  const right = b.getReader();
  let leftChunk: Uint8Array<ArrayBufferLike> = new Uint8Array();
  let rightChunk: Uint8Array<ArrayBufferLike> = new Uint8Array();
  let leftOffset = 0;
  let rightOffset = 0;
  let leftDone = false;
  let rightDone = false;
  try {
    while (true) {
      while (!leftDone && leftOffset === leftChunk.length) {
        const next = await left.read();
        leftDone = next.done;
        leftChunk = next.value ?? new Uint8Array();
        leftOffset = 0;
        if (!leftDone && leftChunk.length === 0) continue;
        break;
      }
      while (!rightDone && rightOffset === rightChunk.length) {
        const next = await right.read();
        rightDone = next.done;
        rightChunk = next.value ?? new Uint8Array();
        rightOffset = 0;
        if (!rightDone && rightChunk.length === 0) continue;
        break;
      }
      if (leftDone || rightDone) return leftDone && rightDone;
      const length = Math.min(leftChunk.length - leftOffset, rightChunk.length - rightOffset);
      for (let index = 0; index < length; index++) {
        if (leftChunk[leftOffset + index] !== rightChunk[rightOffset + index]) return false;
      }
      leftOffset += length;
      rightOffset += length;
    }
  } finally {
    left.releaseLock();
    right.releaseLock();
  }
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
  const entries = [...versions];
  await mapConcurrent(entries, 8, async ([key, version]) => {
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
  const databaseKey = `${prefix}database.sql`;
  await env.BACKUPS.put(databaseKey, database.body, {
    httpMetadata: { contentType: "application/sql; charset=utf-8" },
  });
  const copied = await copyManuscripts(env, backupId);
  const databaseAfter = await exportDatabase(env);
  const initialDatabase = await env.BACKUPS.get(databaseKey);
  if (!initialDatabase?.body) throw new Error("Could not read the initial database export");
  if (!await sameStream(databaseAfter.body, initialDatabase.body)) {
    throw new ConcurrentChangeError("The database");
  }
  if (!sameVersions(copied, objectVersions(await listObjects(env.BUCKET)))) {
    throw new ConcurrentChangeError("Manuscript storage");
  }
  const objects = [...copied.keys()];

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

// Keys come from the backup's own list, but a restore writes to the live bucket, so only
// keys shaped like Lantern's own (under projects/, no empty or dot segments) are accepted.
function restorableKey(key: unknown): key is string {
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
  for (const key of keys) {
    const object = await env.BACKUPS.get(`${BACKUP_PREFIX}${backup.id}/r2/${key}`);
    if (!object?.body) throw new BackupUnreadableError(`Backup ${backup.id} is missing ${key}.`);
    await env.BUCKET.put(key, object.body, {
      httpMetadata: object.httpMetadata,
      customMetadata: object.customMetadata,
    });
  }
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

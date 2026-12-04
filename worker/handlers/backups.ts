import type { BackupRun, BackupStatus } from "../../shared/types";
import type { Env } from "../env";
import { BackupUnreadableError, readBackup, restoreObjects } from "../backups";
import { body, HttpError, json, type Params } from "../http";

// How the nightly backups have gone, for the line at the foot of the shelf.

interface RunRow {
  id: string;
  started_at: string;
  finished_at: string;
  complete: number;
  reason: string | null;
  object_count: number | null;
  chapter_count: number | null;
}

const toRun = (row: RunRow | null): BackupRun | null =>
  row && {
    id: row.id,
    started_at: row.started_at,
    finished_at: row.finished_at,
    complete: row.complete === 1,
    reason: row.reason === "changed" ? "changed" : row.complete === 1 ? null : "failed",
    object_count: row.object_count,
    chapter_count: row.chapter_count,
  };

export async function backupStatus(_req: Request, env: Env): Promise<Response> {
  const cols = "id, started_at, finished_at, complete, reason, object_count, chapter_count";
  const [lastRun, lastComplete, firstProject] = await env.DB.batch([
    env.DB.prepare(`SELECT ${cols} FROM backup_runs ORDER BY started_at DESC LIMIT 1`),
    env.DB.prepare(`SELECT ${cols} FROM backup_runs WHERE complete = 1 ORDER BY started_at DESC LIMIT 1`),
    env.DB.prepare("SELECT MIN(created_at) AS at FROM projects"),
  ]);
  const status: BackupStatus = {
    last_run: toRun((lastRun.results?.[0] as RunRow | undefined) ?? null),
    last_complete: toRun((lastComplete.results?.[0] as RunRow | undefined) ?? null),
    first_project_at: (firstProject.results?.[0] as { at: string | null } | undefined)?.at ?? null,
  };
  return json(status);
}

// ---------- restore ----------
// Used by scripts/restore-backup.mjs after the database has been restored with wrangler.
// Copies a backup's files back in batches so each request stays small.

const MAX_BATCH = 200;

async function backupFor(env: Env, id: string) {
  try {
    const backup = await readBackup(env.BACKUPS, id);
    if (!backup) throw new HttpError(404, `There's no complete backup ${id}. Copy the id of a backup folder that holds manifest.json.`);
    return backup;
  } catch (e) {
    if (e instanceof BackupUnreadableError) throw new HttpError(422, `${e.message} Choose another backup.`);
    throw e;
  }
}

export async function getBackup(_req: Request, env: Env, p: Params): Promise<Response> {
  const { keys, ...summary } = await backupFor(env, p.id);
  return json({ ...summary, object_count: keys.length });
}

export async function restoreBackupFiles(req: Request, env: Env, p: Params): Promise<Response> {
  const input = await body<{ confirm?: unknown; offset?: unknown; limit?: unknown }>(req);
  if (input.confirm !== p.id) throw new HttpError(400, "Send the backup's id as confirm to restore its files.");
  const offset = input.offset ?? 0;
  const limit = input.limit ?? 100;
  if (!Number.isSafeInteger(offset) || (offset as number) < 0 || !Number.isSafeInteger(limit) || (limit as number) < 1 || (limit as number) > MAX_BATCH) {
    throw new HttpError(400, `offset must be 0 or more, and limit between 1 and ${MAX_BATCH}.`);
  }
  const backup = await backupFor(env, p.id);
  const start = offset as number;
  try {
    const restored = await restoreObjects(env, backup, start, limit as number);
    const next = start + restored < backup.keys.length ? start + restored : null;
    return json({ restored, total: backup.keys.length, next });
  } catch (e) {
    if (e instanceof BackupUnreadableError) throw new HttpError(422, `${e.message} Nothing after it was restored; choose another backup.`);
    throw e;
  }
}

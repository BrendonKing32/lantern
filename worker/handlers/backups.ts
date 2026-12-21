import type { BackupRun, BackupStatus, OffsiteRun, OffsiteStatus } from "../../shared/types";
import type { Env } from "../env";
import { BackupUnreadableError, readBackup, restoreObjects } from "../backups";
import { fetchOffsiteNight, listOffsiteNights, offsiteConfig, offsiteName, OffsiteError, OffsiteNightError } from "../offsite";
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
    offsite: await offsiteStatus(env),
  };
  return json(status);
}

interface OffsiteRow {
  backup_id: string | null;
  started_at: string;
  finished_at: string;
  state: string;
  reason: string | null;
  remaining: number | null;
}

const OFFSITE_STATES = ["done", "partial", "failed"] as const;
const OFFSITE_REASONS = ["not_configured", "refused", "unreachable", "failed"] as const;

const toOffsiteRun = (row: OffsiteRow | undefined): OffsiteRun | null =>
  row ? {
    backup_id: row.backup_id,
    started_at: row.started_at,
    finished_at: row.finished_at,
    state: OFFSITE_STATES.find((state) => state === row.state) ?? "failed",
    reason: OFFSITE_REASONS.find((reason) => reason === row.reason) ?? (row.state === "failed" ? "failed" : null),
    remaining: row.remaining,
  } : null;

async function offsiteStatus(env: Env): Promise<OffsiteStatus | null> {
  const config = offsiteConfig(env);
  if (config.state === "off") return null;
  const cols = "backup_id, started_at, finished_at, state, reason, remaining";
  const [lastDone, lastRun, firstRun] = await env.DB.batch([
    env.DB.prepare(`SELECT ${cols} FROM offsite_runs WHERE state = 'done' ORDER BY started_at DESC LIMIT 1`),
    env.DB.prepare(`SELECT ${cols} FROM offsite_runs ORDER BY started_at DESC LIMIT 1`),
    env.DB.prepare("SELECT MIN(started_at) AS at FROM offsite_runs"),
  ]);
  return {
    name: offsiteName(env),
    problem: config.state === "incomplete" ? config.problem : null,
    last_done: toOffsiteRun(lastDone.results?.[0] as OffsiteRow | undefined),
    last_run: toOffsiteRun(lastRun.results?.[0] as OffsiteRow | undefined),
    first_run_at: (firstRun.results?.[0] as { at: string | null } | undefined)?.at ?? null,
  };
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

function batchOf(input: { offset?: unknown; limit?: unknown }): { offset: number; limit: number } {
  const offset = input.offset ?? 0;
  const limit = input.limit ?? 100;
  if (!Number.isSafeInteger(offset) || (offset as number) < 0 || !Number.isSafeInteger(limit) || (limit as number) < 1 || (limit as number) > MAX_BATCH) {
    throw new HttpError(400, `offset must be 0 or more, and limit between 1 and ${MAX_BATCH}.`);
  }
  return { offset: offset as number, limit: limit as number };
}

export async function restoreBackupFiles(req: Request, env: Env, p: Params): Promise<Response> {
  const input = await body<{ confirm?: unknown; offset?: unknown; limit?: unknown }>(req);
  if (input.confirm !== p.id) throw new HttpError(400, "Send the backup's id as confirm to restore its files.");
  const { offset, limit } = batchOf(input);
  const backup = await backupFor(env, p.id);
  const start = offset;
  try {
    const restored = await restoreObjects(env, backup, start, limit);
    const next = start + restored < backup.keys.length ? start + restored : null;
    return json({ restored, total: backup.keys.length, next });
  } catch (e) {
    if (e instanceof BackupUnreadableError) throw new HttpError(422, `${e.message} Nothing after it was restored; choose another backup.`);
    throw e;
  }
}

// ---------- off-site nights ----------
// Used by scripts/restore-backup.mjs --offsite: copy a night from the off-site bucket back into
// lantern-backups, in batches, and then restore it like any other backup.

async function offsiteCall<T>(env: Env, call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (e) {
    if (e instanceof OffsiteNightError) throw new HttpError(e.status, e.message, e.code && { code: e.code });
    if (e instanceof OffsiteError) {
      const name = offsiteName(env);
      if (e.reason === "not_configured") throw new HttpError(409, e.message);
      if (e.reason === "refused") throw new HttpError(502, `Lantern couldn't sign in to ${name}. Check the off-site key.`);
      if (e.reason === "unreachable") throw new HttpError(502, `Lantern couldn't reach ${name}. Try again shortly.`);
      console.error(e.message);
      throw new HttpError(502, `${name} refused the request. Look for “off-site backup failed” in the Worker's logs.`);
    }
    throw e;
  }
}

export async function offsiteNights(_req: Request, env: Env): Promise<Response> {
  return json({ nights: await offsiteCall(env, () => listOffsiteNights(env)) });
}

export async function fetchOffsiteNightFiles(req: Request, env: Env, p: Params): Promise<Response> {
  const input = await body<{ confirm?: unknown; offset?: unknown; limit?: unknown }>(req);
  if (input.confirm !== p.id) throw new HttpError(400, "Send the night's id as confirm to copy it into lantern-backups.");
  const { offset, limit } = batchOf(input);
  return json(await offsiteCall(env, () => fetchOffsiteNight(env, p.id, offset, limit)));
}

import type { BackupRun, BackupStatus } from "../../shared/types";
import type { Env } from "../env";
import { json } from "../http";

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

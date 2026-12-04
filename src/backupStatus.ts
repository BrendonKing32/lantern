import type { BackupStatus } from "../shared/types";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** A backup runs every night, so two days without a complete one means something is wrong. */
export const BACKUP_STALE_MS = 2 * DAY_MS;

export interface BackupNotice {
  /** True when the writer should do something about it. */
  warn: boolean;
  text: string;
}

const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** The line at the foot of the shelf about the nightly backups. */
export function backupNotice(status: BackupStatus, now = Date.now(), format: (iso: string) => string = when): BackupNotice {
  const { last_run: run, last_complete: complete, first_project_at: firstProject } = status;
  const since = (iso: string) => now - Date.parse(iso);

  if (complete && since(complete.finished_at) < BACKUP_STALE_MS) {
    const missed = run && !run.complete && run.started_at > complete.started_at;
    return {
      warn: false,
      text: `Last complete backup ${format(complete.finished_at)}.` +
        (missed ? " The one after it didn't finish; Lantern tries again the next night." : ""),
    };
  }

  // A new install has nothing to warn about until its first night has passed.
  if (!complete && (!firstProject || since(firstProject) < BACKUP_STALE_MS)) {
    return { warn: false, text: "No backup yet. Lantern backs up every night." };
  }

  const lead = complete
    ? `The last complete backup was ${format(complete.finished_at)}, ${Math.floor(since(complete.finished_at) / DAY_MS)} days ago.`
    : "No backup has completed yet.";
  if (!run || (complete && run.id === complete.id)) {
    return {
      warn: true,
      text: `${complete ? `${lead} No backup has run since.` : "No backup has run yet."} Check that the Worker's daily trigger is on and the lantern-backups bucket exists.`,
    };
  }
  if (run.reason === "changed") {
    return {
      warn: true,
      text: `${lead} The latest one stopped because something changed while it was copying. Avoid writing around 03:17 UTC, when it runs.`,
    };
  }
  return {
    warn: true,
    text: `${lead} The latest one failed. Look for “scheduled backup failed” in the Worker's logs.`,
  };
}

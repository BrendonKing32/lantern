import type { BackupStatus, OffsiteRun } from "../shared/types";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** A backup runs every night, so two days without a complete one means something is wrong. */
export const BACKUP_STALE_MS = 2 * DAY_MS;
/** A first push can take several hourly runs after the night's backup, so the off-site copy gets three. */
export const OFFSITE_STALE_MS = 3 * DAY_MS;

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

/** A backup id such as 2026-12-20T03-17-00-000Z, as the ISO time it started. */
const backupTime = (id: string) => id.replace(/T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/, "T$1:$2:$3.$4Z");

const files = (n: number) => `${n.toLocaleString()} ${n === 1 ? "file" : "files"}`;

/**
 * The second line at the foot of the shelf, about the off-site copy, or null when none is set up.
 * It warns when no night has reached the off-site bucket for three days, and says why.
 */
export function offsiteNotice(status: BackupStatus, now = Date.now(), format: (iso: string) => string = when): BackupNotice | null {
  const offsite = status.offsite;
  if (!offsite) return null;
  const { name, problem, last_done: done, last_run: run, first_run_at: firstRun } = offsite;
  const since = (iso: string) => now - Date.parse(iso);
  const at = `Off-site copy at ${name}`;

  // Nothing is pushed until the settings are complete, so waiting would only hide the problem.
  if (problem) return { warn: true, text: `The off-site copy isn't fully set up: ${problem}.` };

  const catchingUp = (run: OffsiteRun | null) =>
    run?.state === "partial" && (!done || run.started_at > done.started_at) ? run : null;
  const partial = catchingUp(run);

  if (done && since(done.finished_at) < OFFSITE_STALE_MS) {
    if (partial) return { warn: false, text: `${at}: catching up, ${files(partial.remaining ?? 0)} to go.` };
    return { warn: false, text: `${at}: the backup from ${format(backupTime(done.backup_id ?? ""))}.` };
  }

  if (!done) {
    if (!firstRun) return { warn: false, text: `${at}: the first copy starts within an hour of the next complete backup.` };
    if (since(firstRun) < OFFSITE_STALE_MS) {
      if (partial) return { warn: false, text: `${at}: catching up, ${files(partial.remaining ?? 0)} to go.` };
      return { warn: false, text: `${at}: the first copy hasn't finished yet. Lantern tries again every hour.` };
    }
  }

  const lead = done
    ? `The off-site copy at ${name} last caught up ${format(done.finished_at)}, ${Math.floor(since(done.finished_at) / DAY_MS)} days ago.`
    : `Nothing has been copied to ${name} yet.`;
  if (partial) {
    return { warn: true, text: `${lead} It's still catching up, ${files(partial.remaining ?? 0)} to go.` };
  }
  if (run?.state === "failed") {
    if (run.reason === "refused") return { warn: true, text: `${lead} Lantern couldn't sign in to ${name}. Check the off-site key.` };
    if (run.reason === "unreachable") return { warn: true, text: `${lead} Lantern couldn't reach ${name}.` };
    return { warn: true, text: `${lead} Look for “off-site backup failed” in the Worker's logs.` };
  }
  // The last push finished, and nothing newer has been tried.
  const newer = status.last_complete && done && status.last_complete.id !== done.backup_id;
  return {
    warn: true,
    text: newer || !done
      ? `${lead} Check that the Worker's hourly trigger is on.`
      : `${lead} It copies each complete nightly backup, so it's waiting for the next one.`,
  };
}

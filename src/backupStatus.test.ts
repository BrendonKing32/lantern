import { describe, expect, it } from "vitest";
import type { BackupRun, BackupStatus, OffsiteRun, OffsiteStatus } from "../shared/types";
import { backupNotice, offsiteNotice } from "./backupStatus";

const NOW = Date.parse("2026-12-10T12:00:00Z");
const format = (iso: string) => iso.slice(0, 10);

function run(day: string, complete: boolean, reason: BackupRun["reason"] = complete ? null : "failed"): BackupRun {
  return {
    id: `${day}T03-17-00-000Z`,
    started_at: `${day}T03:17:00.000Z`,
    finished_at: `${day}T03:18:00.000Z`,
    complete,
    reason,
    object_count: complete ? 12 : null,
    chapter_count: complete ? 4 : null,
  };
}

const notice = (status: Partial<BackupStatus>) =>
  backupNotice({ last_run: null, last_complete: null, first_project_at: "2026-11-01T00:00:00Z", offsite: null, ...status }, NOW, format);

describe("backup notice on the shelf", () => {
  it("quietly gives the last complete backup", () => {
    const last = run("2026-12-10", true);
    expect(notice({ last_run: last, last_complete: last })).toEqual({ warn: false, text: "Last complete backup 2026-12-10." });
  });

  it("mentions a missed night without warning while a recent backup exists", () => {
    expect(notice({ last_run: run("2026-12-10", false), last_complete: run("2026-12-09", true) })).toEqual({
      warn: false,
      text: "Last complete backup 2026-12-09. The one after it didn't finish; Lantern tries again the next night.",
    });
  });

  it("doesn't warn a new install before its first night", () => {
    expect(notice({ first_project_at: "2026-12-10T09:00:00Z" })).toEqual({ warn: false, text: "No backup yet. Lantern backs up every night." });
    expect(notice({ first_project_at: null }).warn).toBe(false);
  });

  it("warns when backups have stopped running", () => {
    const last = run("2026-12-06", true);
    expect(notice({ last_run: last, last_complete: last })).toEqual({
      warn: true,
      text: "The last complete backup was 2026-12-06, 4 days ago. No backup has run since. Check that the Worker's daily trigger is on and the lantern-backups bucket exists.",
    });
    expect(notice({}).text).toBe(
      "No backup has run yet. Check that the Worker's daily trigger is on and the lantern-backups bucket exists.",
    );
  });

  it("says why the latest backup stopped", () => {
    const complete = run("2026-12-07", true);
    expect(notice({ last_run: run("2026-12-10", false, "changed"), last_complete: complete })).toEqual({
      warn: true,
      text: "The last complete backup was 2026-12-07, 3 days ago. The latest one stopped because something changed while it was copying. Avoid writing around 03:17 UTC, when it runs.",
    });
    expect(notice({ last_run: run("2026-12-10", false) })).toEqual({
      warn: true,
      text: "No backup has completed yet. The latest one failed. Look for “scheduled backup failed” in the Worker's logs.",
    });
  });
});

function push(day: string, state: OffsiteRun["state"], extra: Partial<OffsiteRun> = {}): OffsiteRun {
  return {
    backup_id: `${day}T03-17-00-000Z`,
    started_at: `${day}T03:47:00.000Z`,
    finished_at: `${day}T03:48:00.000Z`,
    state,
    reason: state === "failed" ? "failed" : null,
    remaining: state === "partial" ? 120 : state === "done" ? 0 : null,
    ...extra,
  };
}

const offsite = (o: Partial<OffsiteStatus>, status: Partial<BackupStatus> = {}) =>
  offsiteNotice({
    last_run: null,
    last_complete: run("2026-12-10", true),
    first_project_at: "2026-11-01T00:00:00Z",
    offsite: { name: "Backblaze B2", problem: null, last_done: null, last_run: null, first_run_at: null, ...o },
    ...status,
  }, NOW, format);

describe("off-site line on the shelf", () => {
  it("shows nothing new when no off-site copy is set up", () => {
    expect(offsiteNotice({ last_run: null, last_complete: null, first_project_at: null, offsite: null }, NOW, format)).toBeNull();
  });

  it("names the backup it last copied, or how far it has to go", () => {
    const done = push("2026-12-10", "done");
    expect(offsite({ last_done: done, last_run: done, first_run_at: done.started_at }))
      .toEqual({ warn: false, text: "Off-site copy at Backblaze B2: the backup from 2026-12-10." });
    expect(offsite({ last_done: push("2026-12-09", "done"), last_run: push("2026-12-10", "partial"), first_run_at: "2026-12-01" }))
      .toEqual({ warn: false, text: "Off-site copy at Backblaze B2: catching up, 120 files to go." });
    expect(offsite({ last_run: push("2026-12-10", "partial", { remaining: 1 }), first_run_at: "2026-12-10T03:47:00.000Z" }))
      .toEqual({ warn: false, text: "Off-site copy at Backblaze B2: catching up, 1 file to go." });
  });

  it("waits quietly for a new setup's first copy", () => {
    expect(offsite({})).toEqual({ warn: false, text: "Off-site copy at Backblaze B2: the first copy starts within an hour of the next complete backup." });
    expect(offsite({ last_run: push("2026-12-09", "failed", { reason: "unreachable" }), first_run_at: "2026-12-08T03:47:00.000Z" })?.warn).toBe(false);
  });

  it("warns at once when the settings are only partly filled in", () => {
    expect(offsite({ problem: "OFFSITE_BUCKET is missing", last_done: push("2026-12-10", "done") }))
      .toEqual({ warn: true, text: "The off-site copy isn't fully set up: OFFSITE_BUCKET is missing." });
  });

  it("warns after three days without a copy, and says why", () => {
    const done = push("2026-12-07", "done");
    const lead = "The off-site copy at Backblaze B2 last caught up 2026-12-07, 3 days ago.";
    expect(offsite({ last_done: done, last_run: push("2026-12-10", "failed", { reason: "refused" }) }))
      .toEqual({ warn: true, text: `${lead} Lantern couldn't sign in to Backblaze B2. Check the off-site key.` });
    expect(offsite({ last_done: done, last_run: push("2026-12-10", "failed", { reason: "unreachable" }) }))
      .toEqual({ warn: true, text: `${lead} Lantern couldn't reach Backblaze B2.` });
    expect(offsite({ last_done: done, last_run: push("2026-12-10", "failed") }))
      .toEqual({ warn: true, text: `${lead} Look for “off-site backup failed” in the Worker's logs.` });
    expect(offsite({ last_done: done, last_run: push("2026-12-10", "partial") }))
      .toEqual({ warn: true, text: `${lead} It's still catching up, 120 files to go.` });
    expect(offsite({ last_done: done, last_run: done }))
      .toEqual({ warn: true, text: `${lead} Check that the Worker's hourly trigger is on.` });
    expect(offsite({ last_done: done, last_run: done }, { last_complete: run("2026-12-07", true) }))
      .toEqual({ warn: true, text: `${lead} It copies each complete nightly backup, so it's waiting for the next one.` });
    expect(offsite({ last_run: push("2026-12-10", "failed", { reason: "refused" }), first_run_at: "2026-12-07T03:47:00.000Z" }))
      .toEqual({ warn: true, text: "Nothing has been copied to Backblaze B2 yet. Lantern couldn't sign in to Backblaze B2. Check the off-site key." });
  });

  it("starts warning exactly three days after the last copy", () => {
    const at = (finished: string) => offsite({ last_done: push("2026-12-07", "done", { finished_at: finished }) })?.warn;
    expect(at("2026-12-07T12:00:00.001Z")).toBe(false);
    expect(at("2026-12-07T12:00:00.000Z")).toBe(true);
  });
});

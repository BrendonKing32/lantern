import { describe, expect, it } from "vitest";
import type { BackupRun, BackupStatus } from "../shared/types";
import { backupNotice } from "./backupStatus";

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
  backupNotice({ last_run: null, last_complete: null, first_project_at: "2026-11-01T00:00:00Z", ...status }, NOW, format);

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

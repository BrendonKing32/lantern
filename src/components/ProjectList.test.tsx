import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BackupLine } from "./ProjectList";

describe("backup line on the shelf", () => {
  it("stays quiet before the first night and warns once backups stop", () => {
    const fresh = renderToStaticMarkup(<BackupLine status={{ last_run: null, last_complete: null, first_project_at: null, offsite: null }} />);
    expect(fresh).toBe('<p class="backup-line">No backup yet. Lantern backs up every night.</p>');

    const stopped = renderToStaticMarkup(
      <BackupLine status={{ last_run: null, last_complete: null, first_project_at: "2020-01-01T00:00:00Z", offsite: null }} />,
    );
    expect(stopped).toContain('class="backup-line backup-warn"');
    expect(stopped).toContain("No backup has run yet.");
  });

  it("adds a line for the off-site copy only when one is set up", () => {
    const offsite = { name: "Backblaze B2", problem: "OFFSITE_BUCKET is missing", last_done: null, last_run: null, first_run_at: null };
    const html = renderToStaticMarkup(
      <BackupLine status={{ last_run: null, last_complete: null, first_project_at: null, offsite }} />,
    );
    expect(html).toBe(
      '<p class="backup-line">No backup yet. Lantern backs up every night.</p>' +
        '<p class="backup-line backup-offsite backup-warn">The off-site copy isn&#x27;t fully set up: OFFSITE_BUCKET is missing.</p>',
    );
  });
});

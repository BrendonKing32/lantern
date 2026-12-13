import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BackupLine } from "./ProjectList";

describe("backup line on the shelf", () => {
  it("stays quiet before the first night and warns once backups stop", () => {
    const fresh = renderToStaticMarkup(<BackupLine status={{ last_run: null, last_complete: null, first_project_at: null }} />);
    expect(fresh).toBe('<p class="backup-line">No backup yet. Lantern backs up every night.</p>');

    const stopped = renderToStaticMarkup(
      <BackupLine status={{ last_run: null, last_complete: null, first_project_at: "2020-01-01T00:00:00Z" }} />,
    );
    expect(stopped).toContain('class="backup-line backup-warn"');
    expect(stopped).toContain("No backup has run yet.");
  });
});

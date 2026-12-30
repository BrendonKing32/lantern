import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The deferred views must stay out of the app's initial download: one static import anywhere
// in the app would pull a view back into the shell or the novel view. scripts/chunk-graph.mjs
// checks the real build; this catches it before one.

const DEFERRED = ["SubmissionsView", "TimelineView", "AnalyticsView", "BookStructure", "ThemeDesigner", "RelationshipMap", "SeriesGuideView", "SeriesSearchView", "SeriesTimelineView"];
const src = new URL(".", import.meta.url).pathname;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

describe("deferred views", () => {
  it("are imported statically only by each other", () => {
    const offenders: string[] = [];
    for (const file of sources(src)) {
      const name = file.replace(/^.*\//, "").replace(/\.tsx?$/, "");
      if (DEFERRED.includes(name)) continue;
      const text = readFileSync(file, "utf8");
      for (const view of DEFERRED) {
        // `import type` is erased, and import("…") is a dynamic entry point.
        if (new RegExp(`^import (?!type )[^;]*from "[./]*(components/)?${view}";`, "m").test(text)) offenders.push(`${file}: ${view}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

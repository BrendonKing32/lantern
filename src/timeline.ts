import { DAY, parseStoryTime } from "../shared/storyTime";
import { bySpelling, type NameResolver } from "../shared/sceneNames";
import type { SceneMeta } from "../shared/types";

export { sceneOrderNumbers } from "../shared/sceneOrder";

export interface TimelineRow { scene: SceneMeta; reading: number; start: number; end: number }
export interface Timeline {
  kind: "date" | "day" | null;
  rows: TimelineRow[];
  unplaced: { scene: SceneMeta; reason: "none" | "unread" | "other-kind" }[];
  /** One for each point of view; the key is "" for none. */
  lanes: { key: string; name: string }[];
  jumps: Set<string>;
}

export interface Clash { pov: string; a: TimelineRow; b: TimelineRow }

export function findClashes(timeline: Timeline, resolve: NameResolver = bySpelling): Clash[] {
  const clashes: Clash[] = [];
  const named = timeline.rows.map(({ scene }) => ({ pov: resolve(scene.pov), location: resolve(scene.location) }));
  for (let i = 0; i < timeline.rows.length; i++) {
    const a = timeline.rows[i];
    const { pov, location } = named[i];
    if (!pov.key || !location.key) continue;
    for (let j = i + 1; j < timeline.rows.length; j++) {
      const b = timeline.rows[j];
      const other = named[j];
      if (other.pov.key !== pov.key || !other.location.key || other.location.key === location.key) continue;
      // Durations are half-open; an instant occupies its exact start, including another instant.
      const overlap = a.start === a.end
        ? b.start === b.end ? a.start === b.start : a.start >= b.start && a.start < b.end
        : b.start === b.end ? b.start >= a.start && b.start < a.end : a.start < b.end && b.start < a.end;
      if (overlap) clashes.push({ pov: pov.name, a, b });
    }
  }
  return clashes;
}

export function arrangeTimeline(scenes: SceneMeta[], chapterOrder: string[], resolve: NameResolver = bySpelling): Timeline {
  const chapters = new Map(chapterOrder.map((id, i) => [id, i]));
  const ordered = [...scenes].sort((a, b) =>
    (chapters.get(a.chapter_id ?? "") ?? Infinity) - (chapters.get(b.chapter_id ?? "") ?? Infinity)
    || a.position - b.position);
  const parsed = ordered.map((scene) => ({ scene, time: parseStoryTime(scene.story_time) }));
  const dates = parsed.filter(({ time }) => time?.kind === "date").length;
  const days = parsed.filter(({ time }) => time?.kind === "day").length;
  const kind = dates + days === 0 ? null : dates > days ? "date" : days > dates ? "day" : parsed.find(({ time }) => time)?.time?.kind ?? null;
  const rows: TimelineRow[] = [];
  const unplaced: Timeline["unplaced"] = [];
  let reading = 0;
  for (const { scene, time } of parsed) {
    const index = chapters.has(scene.chapter_id ?? "") ? reading++ : -1;
    if (!time || time.kind !== kind) {
      unplaced.push({ scene, reason: !scene.story_time.trim() ? "none" : !time ? "unread" : "other-kind" });
      continue;
    }
    rows.push({
      scene, reading: index, start: time.at,
      end: scene.story_minutes !== null ? time.at + scene.story_minutes : time.precision === "day" ? time.at + DAY : time.at,
    });
  }
  rows.sort((a, b) => a.start - b.start || (a.reading < 0 ? Infinity : a.reading) - (b.reading < 0 ? Infinity : b.reading));
  const named = new Map<string, string>();
  for (const { scene } of rows) {
    const { key, name } = resolve(scene.pov);
    if (!named.has(key)) named.set(key, name);
  }
  const lanes = [...named].map(([key, name]) => ({ key, name })).sort((a, b) => Number(!a.key) - Number(!b.key));
  const jumps = new Set<string>();
  let previous: TimelineRow | undefined;
  for (const row of rows) {
    if (row.reading < 0) continue;
    if (previous && row.reading < previous.reading) jumps.add(row.scene.id);
    previous = row;
  }
  return { kind, rows, unplaced, lanes, jumps };
}

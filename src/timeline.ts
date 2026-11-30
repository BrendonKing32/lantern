import { DAY, parseStoryTime } from "../shared/storyTime";
import type { SceneMeta } from "../shared/types";

export interface TimelineRow { scene: SceneMeta; reading: number; start: number; end: number }
export interface Timeline {
  kind: "date" | "day" | null;
  rows: TimelineRow[];
  unplaced: { scene: SceneMeta; reason: "none" | "unread" | "other-kind" }[];
  lanes: string[];
  jumps: Set<string>;
}

export function arrangeTimeline(scenes: SceneMeta[], chapterOrder: string[]): Timeline {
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
  const lanes = [...new Set(rows.map(({ scene }) => scene.pov.trim()))];
  if (lanes.includes("")) lanes.push(...lanes.splice(lanes.indexOf(""), 1));
  const jumps = new Set<string>();
  let previous: TimelineRow | undefined;
  for (const row of rows) {
    if (row.reading < 0) continue;
    if (previous && row.reading < previous.reading) jumps.add(row.scene.id);
    previous = row;
  }
  return { kind, rows, unplaced, lanes, jumps };
}

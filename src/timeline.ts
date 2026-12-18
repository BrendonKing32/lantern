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

export interface Clash { pov: string; a: TimelineRow; b: TimelineRow }

/** Scene numbers in chapter order, indexed once for all timeline rows. */
export function sceneOrderNumbers(scenes: Pick<SceneMeta, "id" | "chapter_id" | "position">[]): Map<string, number> {
  const byChapter = new Map<string, Pick<SceneMeta, "id" | "chapter_id" | "position">[]>();
  for (const scene of scenes) {
    if (!scene.chapter_id) continue;
    const cards = byChapter.get(scene.chapter_id) ?? [];
    cards.push(scene);
    byChapter.set(scene.chapter_id, cards);
  }
  const numbers = new Map<string, number>();
  for (const cards of byChapter.values()) {
    cards.sort((a, b) => a.position - b.position);
    cards.forEach((scene, index) => numbers.set(scene.id, index + 1));
  }
  return numbers;
}

export function findClashes(timeline: Timeline): Clash[] {
  const clashes: Clash[] = [];
  const normalized = (text: string) => text.trim().toLowerCase();
  for (let i = 0; i < timeline.rows.length; i++) {
    const a = timeline.rows[i];
    const pov = normalized(a.scene.pov);
    const location = normalized(a.scene.location);
    if (!pov || !location) continue;
    for (const b of timeline.rows.slice(i + 1)) {
      if (normalized(b.scene.pov) !== pov || !normalized(b.scene.location) || normalized(b.scene.location) === location) continue;
      // Durations are half-open; an instant occupies its exact start, including another instant.
      const overlap = a.start === a.end
        ? b.start === b.end ? a.start === b.start : a.start >= b.start && a.start < b.end
        : b.start === b.end ? b.start >= a.start && b.start < a.end : a.start < b.end && b.start < a.end;
      if (overlap) clashes.push({ pov: a.scene.pov.trim(), a, b });
    }
  }
  return clashes;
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

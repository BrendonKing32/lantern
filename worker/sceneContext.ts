import { parseStoryTime } from "../shared/storyTime";
import type { SceneMeta } from "../shared/types";
import type { Env } from "./env";

export type SceneDetails = Pick<SceneMeta, "title" | "story_time" | "pov" | "location">;
type SceneContextRow = SceneDetails & Pick<SceneMeta, "id" | "chapter_id">;

export async function loadSceneContext(env: Env, projectId: string): Promise<SceneContextRow[]> {
  const { results } = await env.DB.prepare(
    `SELECT s.id, s.chapter_id, s.title, s.story_time, s.pov, s.location
     FROM scenes s LEFT JOIN chapters c ON c.id = s.chapter_id AND c.project_id = s.project_id
     WHERE s.project_id = ? AND (s.chapter_id IS NULL OR (c.id IS NOT NULL AND c.deleted_at IS NULL))
     ORDER BY s.chapter_id IS NULL, c.position, s.position, s.id`,
  ).bind(projectId).all<SceneContextRow>();
  return results;
}

export function sceneLines(scenes: SceneDetails[] = []): string[] {
  const attr = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  return scenes.filter((s) => s.story_time || s.pov || s.location).map((s) =>
    `<scene title="${attr(s.title)}" when="${attr(s.story_time)}" pov="${attr(s.pov)}" location="${attr(s.location)}"/>`);
}

export function chapterSceneContext(scenes: SceneContextRow[], chapterId: string) {
  const own = scenes.filter((scene) => scene.chapter_id === chapterId);
  const parsed = scenes.map((scene, reading) => ({ scene, reading, time: parseStoryTime(scene.story_time) }));
  const dates = parsed.filter(({ time }) => time?.kind === "date").length;
  const days = parsed.filter(({ time }) => time?.kind === "day").length;
  const kind = dates > days ? "date" : days > dates ? "day" : parsed.find(({ time }) => time)?.time?.kind;
  const ordered = parsed.filter(({ time }) => time && time.kind === kind)
    .sort((a, b) => a.time!.at - b.time!.at || a.reading - b.reading);
  const neighbours = new Set<SceneContextRow>();
  ordered.forEach(({ scene }, i) => {
    if (scene.chapter_id !== chapterId) return;
    for (const next of [ordered[i - 1], ordered[i + 1]]) {
      if (next && next.scene.chapter_id !== chapterId) neighbours.add(next.scene);
    }
  });
  return { own, neighbours: ordered.filter(({ scene }) => neighbours.has(scene)).map(({ scene }) => scene) };
}

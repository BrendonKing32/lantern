import { bookLength, type LengthChapter, type LengthCopy, type LengthMilestone } from "../../shared/bookLength";
import { requireProject } from "../db";
import { HttpError, json, type Handler } from "../http";

function checkedZone(timeZone: string | null): string {
  if (!timeZone) throw new HttpError(400, "timeZone is required, such as Europe/London");
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return timeZone;
  } catch {
    throw new HttpError(400, "Lantern doesn't know this device's time zone. Check the time zone in its settings, then try again.");
  }
}

/** GET /api/projects/:id/length?timeZone= — **How the book grew**, from word counts alone: no text is read. */
export const getBookLength: Handler = async (req, env, p) => {
  const timeZone = checkedZone(new URL(req.url).searchParams.get("timeZone"));
  const project = await requireProject(env, p.id);
  // One transaction: a split or a join can't land between the chapters and their copies.
  const [chapters, copies, milestones] = await env.DB.batch([
    env.DB.prepare("SELECT id, word_count, version, created_at, updated_at, deleted_at FROM chapters WHERE project_id = ?").bind(p.id),
    env.DB.prepare(
      `SELECT s.chapter_id, s.version, s.word_count, s.created_at
         FROM chapters c JOIN chapter_snapshots s ON s.chapter_id = c.id
        WHERE c.project_id = ? ORDER BY s.chapter_id, s.created_at, s.rowid`,
    ).bind(p.id),
    env.DB.prepare("SELECT id, name, word_count, created_at FROM milestones WHERE project_id = ? AND complete = 1 ORDER BY created_at, rowid")
      .bind(p.id),
  ]);
  return json(bookLength({
    projectCreatedAt: project.created_at,
    chapters: chapters.results as unknown as LengthChapter[],
    copies: copies.results as unknown as LengthCopy[],
    milestones: milestones.results as unknown as LengthMilestone[],
    timeZone,
    now: Date.now(),
  }));
};

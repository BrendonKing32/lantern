import type { ProjectTask, TaskPriority } from "../../shared/types";
import { requireProject } from "../db";
import type { Env } from "../env";
import { body, HttpError, isDay, json, newId, now, type Handler } from "../http";

const COLS = "id, project_id, title, notes, due_date, priority, chapter_id, scene_id, completed_at, created_at, updated_at";

function parse(input: unknown, existing?: ProjectTask) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new HttpError(400, "Send a task as an object.");
  const b = input as Record<string, unknown>;
  const title = b.title === undefined ? existing?.title : b.title;
  const notes = b.notes === undefined ? existing?.notes ?? "" : b.notes;
  const due = b.due_date === undefined ? existing?.due_date ?? null : b.due_date;
  const priority = b.priority === undefined ? existing?.priority ?? "normal" : b.priority;
  const chapter = b.chapter_id === undefined ? existing?.chapter_id ?? null : b.chapter_id;
  const scene = b.scene_id === undefined ? existing?.scene_id ?? null : b.scene_id;
  if (typeof title !== "string" || !title.trim() || title.length > 200) throw new HttpError(400, "Task text must be 1 to 200 characters.");
  if (typeof notes !== "string" || notes.length > 4000) throw new HttpError(400, "Task notes must be up to 4000 characters.");
  if (due !== null && (!isDay(due) || new Date(`${due}T00:00:00Z`).toISOString().slice(0, 10) !== due)) throw new HttpError(400, "Due date must be a real day (YYYY-MM-DD).");
  if (priority !== "low" && priority !== "normal" && priority !== "high") throw new HttpError(400, "Priority must be low, normal, or high.");
  if ((chapter !== null && (typeof chapter !== "string" || !chapter)) || (scene !== null && (typeof scene !== "string" || !scene))) throw new HttpError(400, "Choose a chapter or scene.");
  if (chapter && scene) throw new HttpError(400, "Choose either a chapter or a scene, not both.");
  if (b.completed !== undefined && typeof b.completed !== "boolean") throw new HttpError(400, "Completed must be true or false.");
  return { title: title.trim(), notes, due_date: due as string | null, priority: priority as TaskPriority, chapter_id: chapter as string | null, scene_id: scene as string | null, completed: b.completed as boolean | undefined };
}

async function validateLink(env: Env, projectId: string, chapter: string | null, scene: string | null) {
  if (chapter && !await env.DB.prepare("SELECT id FROM chapters WHERE id = ? AND project_id = ? AND deleted_at IS NULL").bind(chapter, projectId).first()) throw new HttpError(400, "That chapter isn't in this novel.");
  if (scene && !await env.DB.prepare("SELECT id FROM scenes WHERE id = ? AND project_id = ? AND (chapter_id IS NULL OR chapter_id IN (SELECT id FROM chapters WHERE deleted_at IS NULL))").bind(scene, projectId).first()) throw new HttpError(400, "That scene isn't in this novel.");
}

async function requireTask(env: Env, id: string): Promise<ProjectTask> {
  const task = await env.DB.prepare(`SELECT ${COLS} FROM project_tasks WHERE id = ? AND project_id IN (SELECT id FROM projects WHERE deleted_at IS NULL)`).bind(id).first<ProjectTask>();
  if (!task) throw new HttpError(404, "Task not found.");
  return task;
}

export async function projectTasks(env: Env, projectId: string): Promise<ProjectTask[]> {
  await requireProject(env, projectId);
  return (await env.DB.prepare(`SELECT ${COLS} FROM project_tasks WHERE project_id = ? ORDER BY completed_at IS NOT NULL, created_at, id`).bind(projectId).all<ProjectTask>()).results;
}

export const listTasks: Handler = async (_req, env, p) => json(await projectTasks(env, p.id));
/**
 * A new task in a novel. With a receipt (a connector operation_id, worker/mcp/operations.ts), the
 * receipt is written in the same batch as the task, so it lands only with it.
 */
export async function insertTask(
  env: Env, projectId: string, input: unknown, receipt?: (task: ProjectTask) => D1PreparedStatement,
): Promise<ProjectTask> {
  await requireProject(env, projectId);
  const task = parse(input);
  await validateLink(env, projectId, task.chapter_id, task.scene_id);
  const ts = now();
  const row: ProjectTask = {
    id: newId(), project_id: projectId, title: task.title, notes: task.notes, due_date: task.due_date, priority: task.priority,
    chapter_id: task.chapter_id, scene_id: task.scene_id, completed_at: task.completed ? ts : null, created_at: ts, updated_at: ts,
  };
  const insert = env.DB.prepare(`INSERT INTO project_tasks (${COLS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING ${COLS}`)
    .bind(row.id, row.project_id, row.title, row.notes, row.due_date, row.priority, row.chapter_id, row.scene_id, row.completed_at, row.created_at, row.updated_at);
  if (!receipt) return (await insert.first<ProjectTask>())!;
  await env.DB.batch([insert, receipt(row)]);
  return row;
}

export const createTask: Handler = async (req, env, p) => json(await insertTask(env, p.id, await body<unknown>(req)), 201);
export const updateTask: Handler = async (req, env, p) => {
  const old = await requireTask(env, p.id);
  const task = parse(await body<unknown>(req), old);
  if (task.chapter_id !== old.chapter_id || task.scene_id !== old.scene_id) await validateLink(env, old.project_id, task.chapter_id, task.scene_id);
  const ts = now();
  const result = await env.DB.prepare(`UPDATE project_tasks SET title = ?, notes = ?, due_date = ?, priority = ?, chapter_id = ?, scene_id = ?, completed_at = ?, updated_at = ?
    WHERE id = ? AND project_id IN (SELECT id FROM projects WHERE deleted_at IS NULL)
      AND title = ? AND notes = ? AND due_date IS ? AND priority = ? AND chapter_id IS ? AND scene_id IS ? AND completed_at IS ?
    RETURNING ${COLS}`)
    .bind(task.title, task.notes, task.due_date, task.priority, task.chapter_id, task.scene_id, task.completed === undefined ? old.completed_at : task.completed ? old.completed_at ?? ts : null, ts, p.id,
      old.title, old.notes, old.due_date, old.priority, old.chapter_id, old.scene_id, old.completed_at).first<ProjectTask>();
  if (!result) {
    await requireTask(env, p.id);
    throw new HttpError(409, "This task changed while saving. Open it again and retry.");
  }
  return json(result);
};
export const deleteTask: Handler = async (_req, env, p) => {
  await requireTask(env, p.id);
  await env.DB.prepare("DELETE FROM project_tasks WHERE id = ?").bind(p.id).run();
  return json({ ok: true });
};

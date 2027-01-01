import { useEffect, useState } from "react";
import type { ChapterMeta, ProjectTask, ProjectTaskInput, SceneMeta, TaskPriority } from "../../shared/types";
import { api, describeError } from "../api";
import { useFound } from "./useFound";

interface Props {
  projectId: string;
  chapters: ChapterMeta[];
  scenes: SceneMeta[] | null;
  scenesError: string | null;
  offline: boolean;
  /** Changes when tasks may have moved to another chapter, to list them again. */
  refresh: number;
  /** The task a search result opened. */
  foundId?: string;
  onOpenChapter: (id: string) => void;
  onOpenScene: (id: string) => void;
}

const blank = (): ProjectTaskInput => ({ title: "", notes: "", due_date: null, priority: "normal", chapter_id: null, scene_id: null });
const offlineMessage = "To-do needs a connection. Reconnect and try again.";

export function TasksView({ projectId, chapters, scenes, scenesError, offline, refresh, foundId, onOpenChapter, onOpenScene }: Props) {
  const [tasks, setTasks] = useState<ProjectTask[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [form, setForm] = useState<ProjectTaskInput>(blank);
  const [busy, setBusy] = useState(false);
  const foundTask = useFound<HTMLLIElement>(!!tasks?.some((t) => t.id === foundId));

  useEffect(() => {
    let active = true;
    setTasks(null);
    setError(null);
    if (!offline) api.tasks(projectId).then((list) => { if (active) setTasks(list); }, (e) => { if (active) setError(describeError(e)); });
    return () => { active = false; };
  }, [projectId, offline, refresh]);

  const run = async (action: () => Promise<void>) => {
    if (offline || busy) return;
    setBusy(true);
    setError(null);
    try { await action(); } catch (e) { setError(describeError(e)); } finally { setBusy(false); }
  };
  const edit = (task: ProjectTask) => {
    setForm({ title: task.title, notes: task.notes, due_date: task.due_date, priority: task.priority, chapter_id: task.chapter_id, scene_id: task.scene_id });
    setEditing(task.id);
  };
  const save = () => void run(async () => {
    const saved = editing === "new" ? await api.createTask(projectId, form) : await api.updateTask(editing!, form);
    setTasks((list) => editing === "new" ? [...(list ?? []), saved] : (list ?? []).map((t) => t.id === saved.id ? saved : t));
    setEditing(null);
    setForm(blank());
  });
  const link = form.chapter_id ? `chapter:${form.chapter_id}` : form.scene_id ? `scene:${form.scene_id}` : "";
  const missingLink = link && !(form.chapter_id ? chapters.some((c) => c.id === form.chapter_id) : scenes?.some((s) => s.id === form.scene_id));

  return <section className="tasks-view view-page" aria-label="To-do">
    <h2 className="view-title">To-do</h2>
    <p>Keep track of actions for this novel.</p>
    {offline && <p role="status">{offlineMessage}</p>}
    {error && <p role="alert">{error}</p>}
    {scenesError && <p role="alert">Scenes didn't load: {scenesError}</p>}
    {!offline && !tasks && !error && <p>Loading tasks…</p>}
    {tasks && <>
      {editing === null && <button className="btn btn-lamp" disabled={offline || busy} onClick={() => { setForm(blank()); setEditing("new"); }}>Add task</button>}
      {editing !== null && <form className="task-form" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <label>Task<input value={form.title} maxLength={200} required onChange={(e) => setForm({ ...form, title: e.target.value })} /></label>
        <label>Notes<textarea value={form.notes} maxLength={4000} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></label>
        <label>Due date<input type="date" value={form.due_date ?? ""} onChange={(e) => setForm({ ...form, due_date: e.target.value || null })} /></label>
        <label>Priority<select value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value as TaskPriority })}>
          <option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option>
        </select></label>
        <label>Chapter or scene<select value={link} disabled={!scenes && !scenesError} onChange={(e) => {
          const value = e.target.value;
          setForm({ ...form, chapter_id: value.startsWith("chapter:") ? value.slice(8) : null, scene_id: value.startsWith("scene:") ? value.slice(6) : null });
        }}>
          <option value="">None</option>
          {missingLink && <option value={link}>Unavailable link</option>}
          <optgroup label="Chapters">{chapters.map((c) => <option key={c.id} value={`chapter:${c.id}`}>{c.title}</option>)}</optgroup>
          <optgroup label="Scenes">{(scenes ?? []).map((s) => <option key={s.id} value={`scene:${s.id}`}>{s.title}</option>)}</optgroup>
        </select></label>
        <div className="task-actions"><button className="btn btn-lamp" disabled={offline || busy}>Save</button>
          <button type="button" className="btn btn-quiet" onClick={() => setEditing(null)}>Cancel</button></div>
      </form>}
      {tasks.length === 0 ? <p>No tasks yet.</p> : <ul className="task-list">{[...tasks].sort((a, b) => Number(!!a.completed_at) - Number(!!b.completed_at)).map((task) => {
        const chapter = chapters.find((c) => c.id === task.chapter_id);
        const scene = scenes?.find((s) => s.id === task.scene_id);
        return <li key={task.id} {...(task.id === foundId && { ref: foundTask, tabIndex: -1, className: "is-found" })}>
          <label><input type="checkbox" checked={!!task.completed_at} disabled={offline || busy} onChange={(e) => {
            const completed = e.target.checked;
            setTasks((list) => (list ?? []).map((t) => t.id === task.id ? { ...t, completed_at: completed ? new Date().toISOString() : null } : t));
            void run(async () => {
              try {
                const result = await api.updateTask(task.id, { completed });
                setTasks((list) => (list ?? []).map((t) => t.id === result.id ? result : t));
              } catch (e) {
                setTasks((list) => (list ?? []).map((t) => t.id === task.id ? task : t));
                throw e;
              }
            });
          }} /> {task.title}</label>
          <p>{task.priority} priority{task.due_date ? ` · Due ${task.due_date}` : ""}</p>
          {task.notes && <p className="task-notes">{task.notes}</p>}
          {chapter && <button className="btn btn-quiet" onClick={() => onOpenChapter(chapter.id)}>Chapter: {chapter.title}</button>}
          {scene && <button className="btn btn-quiet" onClick={() => onOpenScene(scene.id)}>Scene: {scene.title}</button>}
          {(task.chapter_id && !chapter || task.scene_id && scenes && !scene) && <p>Linked chapter or scene unavailable.</p>}
          <div className="task-actions"><button className="btn btn-quiet" disabled={offline || busy || editing !== null} onClick={() => edit(task)}>Edit</button>
            <button className="btn btn-quiet" disabled={offline || busy || editing !== null} onClick={() => {
              if (!confirm("Delete this task?")) return;
              void run(async () => { await api.deleteTask(task.id); setTasks((list) => (list ?? []).filter((t) => t.id !== task.id)); });
            }}>Delete</button></div>
        </li>;
      })}</ul>}
    </>}
  </section>;
}

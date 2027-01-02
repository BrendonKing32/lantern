import { MAX_THREAD_NAME_CHARS, MAX_THREAD_NOTE_CHARS, MAX_THREADS } from "../../shared/plotThreads";
import type { PlotThread, SceneThread } from "../../shared/types";
import { requireProject } from "../db";
import { HttpError, json, type Handler } from "../http";
import { itemHandlers, markList, objectBody, type CardMarks } from "./cardItems";

// Plot threads (docs/design/plot-threads.md): story lines tagged on scene cards. What they share with
// plants and payoffs is in cardItems.ts. A card's own tags are written with the card, in scenes.ts.

const LIST_ERROR = "The thread list is out of date. Reload and try again.";
const NOT_OBJECT = "Send a thread as an object.";

const handlers = itemHandlers<PlotThread>({
  table: "plot_threads",
  cols: "id, project_id, name, note, position, created_at, updated_at",
  order: "position, id",
  first: { column: "position", value: "(SELECT COALESCE(MAX(position), -1) + 1 FROM plot_threads WHERE project_id = projects.id)" },
  max: MAX_THREADS,
  maxNameChars: MAX_THREAD_NAME_CHARS,
  maxNoteChars: MAX_THREAD_NOTE_CHARS,
  read: (row) => row as unknown as PlotThread,
  words: {
    notObject: NOT_OBJECT,
    noName: "Give the thread a name.",
    longName: `A thread's name can be up to ${MAX_THREAD_NAME_CHARS} characters. Shorten the name.`,
    longNote: `A note on a thread can be up to ${MAX_THREAD_NOTE_CHARS.toLocaleString("en-US")} characters. Shorten the note.`,
    noChange: "Choose a change to the thread.",
    taken: (name) => `This novel already has a thread called “${name}”. Choose another name.`,
    full: `This novel has ${MAX_THREADS} threads, the most it can hold. Use one of those instead.`,
    fullCode: "threads_full",
    missing: "Thread not found.",
    outOfDate: LIST_ERROR,
  },
});

/** The novel's threads in order. The caller checks the novel exists. */
export const threadsOf = handlers.itemsOf;
/** GET /api/projects/:id/threads — the novel's threads in order. */
export const listThreads = handlers.listItems;
/** POST /api/projects/:id/threads — `{ name, note? }`, added at the end. */
export const createThread = handlers.createItem;
/** PATCH /api/threads/:id — `{ name?, note? }`. */
export const updateThread = handlers.updateItem;
/** DELETE /api/threads/:id — the thread and its tags. Its scene cards stay. */
export const deleteThread = handlers.deleteItem;

/** Check a card's whole thread list as the app sends it. */
export function threadMarks(value: unknown): CardMarks {
  const tags = markList<SceneThread>(value, MAX_THREADS, (tag) => typeof tag.resolves === "boolean",
    "threads must list each of the card's threads once, with its id and whether it's resolved here");
  return {
    items: "plot_threads", marks: "scene_threads", itemColumn: "thread_id", valueColumn: "resolves",
    list: tags.map(({ id, resolves }) => ({ id, value: resolves })),
    missing: "One of those threads isn't in this novel any more. Reload and try again.",
  };
}

/** PUT /api/projects/:id/threads/order — `{ ids }`, every thread of the novel once. */
export const reorderThreads: Handler = async (req, env, p) => {
  const b = await objectBody(req, NOT_OBJECT);
  if (!Array.isArray(b.ids) || !b.ids.every((id) => typeof id === "string")) throw new HttpError(400, "ids must be a list of thread ids");
  await requireProject(env, p.id);
  const ids = b.ids as string[];
  const existing = new Set((await threadsOf(env, p.id)).map((t) => t.id));
  if (ids.length !== existing.size || new Set(ids).size !== ids.length || !ids.every((id) => existing.has(id))) {
    throw new HttpError(409, LIST_ERROR);
  }
  // One statement, and only while the list is still the one checked above.
  const list = JSON.stringify(ids);
  const result = await env.DB.prepare(
    `UPDATE plot_threads SET position = (SELECT CAST(key AS INTEGER) FROM json_each(?) WHERE value = plot_threads.id)
     WHERE project_id = ? AND id IN (SELECT value FROM json_each(?))
       AND (SELECT COUNT(*) FROM plot_threads WHERE project_id = ?) = ?
       AND (SELECT COUNT(*) FROM plot_threads WHERE project_id = ? AND id IN (SELECT value FROM json_each(?))) = ?`,
  ).bind(list, p.id, list, p.id, ids.length, p.id, list, ids.length).run();
  if (result.meta.changes !== ids.length) throw new HttpError(409, LIST_ERROR);
  return json({ ok: true });
};

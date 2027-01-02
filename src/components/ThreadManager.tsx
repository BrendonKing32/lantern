import { useState } from "react";
import type { PlotThread, SceneMeta } from "../../shared/types";
import { MAX_THREAD_NAME_CHARS, MAX_THREAD_NOTE_CHARS } from "../../shared/plotThreads";
import { deleteThreadConfirm } from "../threadSummary";
import { AddThread } from "./SceneThreads";
import { useFound } from "./useFound";
import { useItemEditor } from "./useItemEditor";

/** Each rejects with the reason when it can't. */
export interface ThreadActions {
  onAddThread: (name: string) => Promise<unknown>;
  /** `onSaved` runs once the change is saved, before the list reloads. */
  onEditThread: (id: string, patch: { name?: string; note?: string }, onSaved?: () => void) => Promise<void>;
  /** Every thread, in its new order. */
  onReorderThreads: (ids: string[]) => Promise<void>;
  onDeleteThread: (id: string) => Promise<void>;
}

interface Props extends ThreadActions {
  threads: PlotThread[];
  scenes: SceneMeta[];
  offline: boolean;
  /** The thread a search result opened, with the list open at it. */
  foundId?: string;
}

/** By thread's Threads: add, rename, reorder and delete the novel's threads, and write a note on each. */
export function ThreadManager({ threads, scenes, offline, foundId, onAddThread, onEditThread, onReorderThreads, onDeleteThread }: Props) {
  const [open, setOpen] = useState(foundId !== undefined);
  const foundItem = useFound<HTMLLIElement>(threads.some((thread) => thread.id === foundId));
  const { section, busy, error, strayError, editingId, change, adding, begin, form } = useItemEditor<HTMLDivElement>({
    items: threads, what: "the thread", offline, onEdit: onEditThread,
  });

  const add = (name: string) => adding(async () => {
    await onAddThread(name);
    setOpen(true);
  });
  const move = (index: number, by: -1 | 1) => {
    const ids = threads.map((thread) => thread.id);
    [ids[index], ids[index + by]] = [ids[index + by], ids[index]];
    const id = threads[index].id;
    void change(id, () => onReorderThreads(ids), by < 0 ? [`${id}:up`, `${id}:down`] : [`${id}:down`, `${id}:up`]);
  };
  const remove = (thread: PlotThread, index: number) => {
    const cards = scenes.filter((scene) => scene.threads.some((tag) => tag.id === thread.id)).length;
    if (!confirm(deleteThreadConfirm(thread.name, cards))) return;
    const next = threads[index + 1] ?? threads[index - 1];
    void change(thread.id, () => onDeleteThread(thread.id), next ? [`${next.id}:edit`] : ["new"]);
  };

  const shown = open || threads.length === 0;
  return (
    <div className="thread-manager" ref={section}>
      {threads.length === 0
        ? <p>No threads yet. Add one, such as a subplot or a secret, then tick it on the scene cards that carry it.</p>
        : <button type="button" className="btn" aria-expanded={shown} onClick={() => setOpen(!open)}>Threads</button>}
      {shown && (
        <section className="thread-list" aria-label="Threads">
          {threads.length > 0 && (
            <ol>
              {threads.map((thread, i) => (
                <li key={thread.id} {...(thread.id === foundId && { ref: foundItem, tabIndex: -1, className: "is-found" })}>
                  {editingId === thread.id ? form(
                    thread, { name: MAX_THREAD_NAME_CHARS, note: MAX_THREAD_NOTE_CHARS }, "What it's about, or how it should end (optional)",
                  ) : <>
                    <span>{thread.name}</span>
                    <button type="button" className="btn btn-quiet" data-control={`${thread.id}:edit`} disabled={offline || busy} aria-label={`Edit ${thread.name}`}
                      onClick={() => begin(thread)}>Edit</button>
                    <button type="button" className="btn btn-quiet" data-control={`${thread.id}:up`} disabled={offline || busy || i === 0} aria-label={`Move ${thread.name} up`}
                      onClick={() => move(i, -1)}>Up</button>
                    <button type="button" className="btn btn-quiet" data-control={`${thread.id}:down`} disabled={offline || busy || i === threads.length - 1} aria-label={`Move ${thread.name} down`}
                      onClick={() => move(i, 1)}>Down</button>
                    <button type="button" className="btn btn-quiet" disabled={offline || busy} aria-label={`Delete ${thread.name}`}
                      onClick={() => remove(thread, i)}>Delete</button>
                    {thread.note && <p className="thread-note">{thread.note}</p>}
                  </>}
                  {error?.id === thread.id && <p className="scene-meta" role="alert">{error.message}</p>}
                </li>
              ))}
            </ol>
          )}
          {strayError && <p className="scene-meta" role="alert">{strayError}</p>}
          <AddThread count={threads.length} offline={offline} busy={busy} onAdd={add} />
        </section>
      )}
    </div>
  );
}

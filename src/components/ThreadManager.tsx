import { useLayoutEffect, useRef, useState } from "react";
import type { PlotThread, SceneMeta } from "../../shared/types";
import { MAX_THREAD_NAME_CHARS, MAX_THREAD_NOTE_CHARS } from "../../shared/plotThreads";
import { describeError } from "../api";
import { mayLeave, useLeaveGuard } from "../leaveGuard";
import { deleteThreadConfirm } from "../threadSummary";
import { AddThread } from "./SceneThreads";
import { useFound } from "./useFound";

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
  const [editing, setEditing] = useState<{ id: string; name: string; note: string } | null>(null);
  const edited = editing && threads.find((thread) => thread.id === editing.id);
  useLeaveGuard(edited && (editing.name !== edited.name || editing.note !== edited.note)
    ? `Leave without saving? Your changes to the thread “${edited.name}” will be lost.` : null);
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const [error, setError] = useState<{ id: string; message: string } | null>(null);
  const section = useRef<HTMLDivElement>(null);
  // The control to focus once a change is on screen, first match that can take it.
  const refocus = useRef<string[]>([]);
  useLayoutEffect(() => {
    if (busy || !refocus.current.length) return;
    const names = refocus.current;
    refocus.current = [];
    for (const name of names) {
      const control = section.current?.querySelector<HTMLElement>(`[data-control="${name}"]:not(:disabled)`);
      if (control) return control.focus();
    }
  });

  /** One change at a time. What goes wrong is said beside the thread it was for. */
  const change = async (id: string, action: () => Promise<unknown>, focus: string[]) => {
    if (working.current || offline) return;
    working.current = true;
    setBusy(true);
    setError(null);
    try {
      await action();
      refocus.current = focus;
    } catch (e) {
      refocus.current = [`${id}:name`, ...focus];
      setError({ id, message: describeError(e) });
    } finally {
      working.current = false;
      setBusy(false);
    }
  };

  /** The field shows what goes wrong itself. */
  const add = async (name: string) => {
    working.current = true;
    setBusy(true);
    setError(null);
    try {
      await onAddThread(name);
      setOpen(true);
    } finally {
      refocus.current = ["new"];
      working.current = false;
      setBusy(false);
    }
  };
  const save = async () => {
    if (!edited || !editing.name.trim()) return;
    const { id, note } = editing;
    const name = editing.name.trim();
    // Only what changed, so an edit made elsewhere to the other field stays.
    const patch = { ...(name === edited.name ? {} : { name }), ...(note === edited.note ? {} : { note }) };
    if (!Object.keys(patch).length) return stopEditing(id);
    // Anything typed since Save was pressed isn't saved yet, so then the form stays open.
    await change(id, () => onEditThread(id, patch, () => setEditing((current) => current === editing ? null : current)), [`${id}:edit`]);
  };
  const stopEditing = (id: string) => {
    refocus.current = [`${id}:edit`];
    setEditing(null);
    setError(null);
  };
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
  // An error about a thread that has since gone is said at the foot of the list.
  const strayError = error && !threads.some((thread) => thread.id === error.id) ? error.message : null;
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
                  {editing?.id === thread.id ? (
                    <form onSubmit={(e) => { e.preventDefault(); void save(); }}
                      onKeyDown={(e) => {
                        if (e.key !== "Escape" || e.nativeEvent.isComposing || busy) return;
                        // A name is quick to type again; a note isn't.
                        if (editing.note === thread.note || mayLeave()) stopEditing(thread.id);
                      }}>
                      <input aria-label={`New name for ${thread.name}`} data-control={`${thread.id}:name`} maxLength={MAX_THREAD_NAME_CHARS} autoFocus
                        value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
                      <textarea aria-label={`Note on ${thread.name}`} placeholder="What it's about, or how it should end (optional)" maxLength={MAX_THREAD_NOTE_CHARS} rows={3}
                        value={editing.note} onChange={(e) => setEditing({ ...editing, note: e.target.value })} />
                      <button className="btn btn-quiet" disabled={offline || busy || !editing.name.trim()}>Save</button>
                      <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => stopEditing(thread.id)}>Cancel</button>
                    </form>
                  ) : <>
                    <span>{thread.name}</span>
                    <button type="button" className="btn btn-quiet" data-control={`${thread.id}:edit`} disabled={offline || busy} aria-label={`Edit ${thread.name}`}
                      onClick={() => {
                        if (!mayLeave()) return;
                        setError(null);
                        setEditing({ id: thread.id, name: thread.name, note: thread.note });
                      }}>Edit</button>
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

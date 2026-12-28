import { useState } from "react";
import type { PlotThread, SceneThread } from "../../shared/types";
import { MAX_THREAD_NAME_CHARS, MAX_THREADS } from "../../shared/plotThreads";
import { describeError } from "../api";

interface Props {
  /** The novel's threads, in order; null when they couldn't be loaded. */
  threads: PlotThread[] | null;
  /** The threads ticked on this card. */
  tags: SceneThread[];
  offline: boolean;
  /** The card or a thread is being saved. */
  busy: boolean;
  onChange: (tags: SceneThread[]) => void;
  /** Make a thread and tick it. Rejects with the reason when it can't. */
  onAdd: (name: string) => Promise<void>;
}

/** The card editor's Threads: a tick box for each, Resolves it here beside the ticked ones, and Add a thread. */
export function SceneThreadsEditor({ threads, tags, offline, busy, onChange, onAdd }: Props) {
  return (
    <fieldset className="scene-threads">
      <legend>Threads</legend>
      {threads === null ? <p className="scene-meta">Threads didn't load. Close Scenes and open it again to change them.</p> : <>
        {threads.length > 0 && (
          <ul>
            {threads.map((thread) => {
              const tag = tags.find((t) => t.id === thread.id);
              return (
                <li key={thread.id}>
                  <label title={thread.note || undefined}>
                    <input type="checkbox" checked={!!tag} disabled={busy} onChange={(e) => onChange(e.target.checked
                      ? [...tags, { id: thread.id, resolves: false }]
                      : tags.filter((t) => t.id !== thread.id))} />
                    <span>{thread.name}</span>
                  </label>
                  {tag && (
                    <label className="scene-thread-resolves">
                      <input type="checkbox" checked={tag.resolves} disabled={busy} aria-label={`Resolves it here: ${thread.name}`}
                        onChange={(e) => onChange(tags.map((t) => t.id === thread.id ? { ...t, resolves: e.target.checked } : t))} />
                      <span>Resolves it here</span>
                    </label>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        <AddThread count={threads.length} offline={offline} busy={busy} onAdd={onAdd} />
      </>}
    </fieldset>
  );
}

interface AddThreadProps {
  /** How many threads the novel has now. */
  count: number;
  offline: boolean;
  busy: boolean;
  /** Make a thread. Rejects with the reason when it can't. */
  onAdd: (name: string) => Promise<void>;
}

/** The field that names a new thread, for the card editor and for Threads in By thread. */
export function AddThread({ count, offline, busy, onAdd }: AddThreadProps) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const full = count >= MAX_THREADS;
  const canAdd = !busy && !offline && !full && !!name.trim();

  const add = async () => {
    if (!canAdd) return;
    setError(null);
    try {
      await onAdd(name.trim());
      setName("");
    } catch (e) {
      setError(describeError(e));
    }
  };

  return (
    <>
      {full ? <p className="scene-meta">This novel has {MAX_THREADS} threads, the most it can hold.</p> : (
        <div className="scene-thread-add">
          <input aria-label="New thread" data-control="new" placeholder="A subplot or a secret" maxLength={MAX_THREAD_NAME_CHARS} value={name} disabled={offline}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
              e.preventDefault();
              void add();
            }} />
          <button type="button" className="btn btn-quiet" disabled={!canAdd} onClick={() => void add()}>Add a thread</button>
        </div>
      )}
      {offline && <p className="scene-meta">Reconnect to add a thread.</p>}
      {error && <p className="scene-meta" role="alert">{error}</p>}
    </>
  );
}

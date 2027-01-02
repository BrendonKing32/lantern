import type { PlotThread, SceneThread } from "../../shared/types";
import { MAX_THREAD_NAME_CHARS, MAX_THREADS } from "../../shared/plotThreads";
import { AddItem } from "./AddItem";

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
export function AddThread(props: AddThreadProps) {
  return <AddItem {...props} max={MAX_THREADS} maxChars={MAX_THREAD_NAME_CHARS} words={{
    field: "New thread", hint: "A subplot or a secret", button: "Add a thread", offline: "Reconnect to add a thread.",
    full: `This novel has ${MAX_THREADS} threads, the most it can hold.`,
  }} />;
}

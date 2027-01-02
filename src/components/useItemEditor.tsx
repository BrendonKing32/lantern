import { useLayoutEffect, useRef, useState } from "react";
import { describeError } from "../api";
import { mayLeave, useLeaveGuard } from "../leaveGuard";

interface Item { id: string; name: string; note: string }

interface Inputs {
  items: Item[];
  /** What one is called in the question about unsaved changes, such as "the thread". Empty for just its name. */
  what: string;
  offline: boolean;
  /** `onSaved` runs once the change is saved, before the list reloads. Rejects with the reason when it can't. */
  onEdit: (id: string, patch: { name?: string; note?: string }, onSaved?: () => void) => Promise<void>;
}

/**
 * Changing a list of named items in place, for Threads in By thread and for Payoffs: one change at a
 * time, where focus goes after it, what went wrong and beside which item, and the name and note form.
 * Controls take part by their `data-control`, "<id>:edit" or "<id>:name" for an item's own.
 */
export function useItemEditor<Section extends HTMLElement>({ items, what, offline, onEdit }: Inputs) {
  const [editing, setEditing] = useState<Item | null>(null);
  const edited = editing && items.find((item) => item.id === editing.id);
  useLeaveGuard(edited && (editing.name !== edited.name || editing.note !== edited.note)
    ? `Leave without saving? Your changes to ${what && `${what} `}“${edited.name}” will be lost.` : null);
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const [error, setError] = useState<{ id: string; message: string } | null>(null);
  const section = useRef<Section>(null);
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

  /** One change at a time. What goes wrong is said beside the item it was for. */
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
  /** Run an addition, whose field shows what goes wrong itself. */
  const adding = async (action: () => Promise<unknown>) => {
    working.current = true;
    setBusy(true);
    setError(null);
    try {
      await action();
    } finally {
      refocus.current = ["new"];
      working.current = false;
      setBusy(false);
    }
  };
  const begin = ({ id, name, note }: Item) => {
    if (!mayLeave()) return;
    setError(null);
    setEditing({ id, name, note });
  };
  const stop = (id: string) => {
    refocus.current = [`${id}:edit`];
    setEditing(null);
    setError(null);
  };
  const save = async () => {
    if (!edited || !editing.name.trim()) return;
    const { id, note } = editing;
    const name = editing.name.trim();
    // Only what changed, so an edit made elsewhere to the other field stays.
    const patch = { ...(name === edited.name ? {} : { name }), ...(note === edited.note ? {} : { note }) };
    if (!Object.keys(patch).length) return stop(id);
    // Anything typed since Save was pressed isn't saved yet, so then the form stays open.
    await change(id, () => onEdit(id, patch, () => setEditing((current) => current === editing ? null : current)), [`${id}:edit`]);
  };

  /** The name and note form, in place of the item being edited. */
  const form = (item: Item, limits: { name: number; note: number }, noteHint: string) => editing && (
    <form onSubmit={(e) => { e.preventDefault(); void save(); }}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.nativeEvent.isComposing || busy) return;
        // A name is quick to type again; a note isn't.
        if (editing.note === item.note || mayLeave()) stop(item.id);
      }}>
      <input aria-label={`New name for ${item.name}`} data-control={`${item.id}:name`} maxLength={limits.name} autoFocus
        value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
      <textarea aria-label={`Note on ${item.name}`} placeholder={noteHint} maxLength={limits.note} rows={3}
        value={editing.note} onChange={(e) => setEditing({ ...editing, note: e.target.value })} />
      <button className="btn btn-quiet" disabled={offline || busy || !editing.name.trim()}>Save</button>
      <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => stop(item.id)}>Cancel</button>
    </form>
  );

  // An error about an item that has since gone has no item to be said beside.
  const strayError = error && !items.some((item) => item.id === error.id) ? error.message : null;
  return { section, busy, error, strayError, editingId: editing?.id ?? null, change, adding, begin, form };
}

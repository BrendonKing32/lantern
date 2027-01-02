import { useState } from "react";
import { describeError } from "../api";

interface Props {
  /** How many the novel has now, and the most it can hold. */
  count: number;
  max: number;
  maxChars: number;
  offline: boolean;
  busy: boolean;
  words: { field: string; hint: string; button: string; offline: string; full: string };
  /** Make one. Rejects with the reason when it can't. */
  onAdd: (name: string) => Promise<void>;
}

/** The field that names a new thread, or a new clue, secret or promise. */
export function AddItem({ count, max, maxChars, offline, busy, words, onAdd }: Props) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const full = count >= max;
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
      {full ? <p className="scene-meta">{words.full}</p> : (
        <div className="scene-thread-add">
          <input aria-label={words.field} data-control="new" placeholder={words.hint} maxLength={maxChars} value={name} disabled={offline}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
              e.preventDefault();
              void add();
            }} />
          <button type="button" className="btn btn-quiet" disabled={!canAdd} onClick={() => void add()}>{words.button}</button>
        </div>
      )}
      {offline && <p className="scene-meta">{words.offline}</p>}
      {error && <p className="scene-meta" role="alert">{error}</p>}
    </>
  );
}

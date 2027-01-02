import { useLayoutEffect, useRef } from "react";
import type { Payoff, PayoffRole, ScenePayoff } from "../../shared/types";
import { MAX_PAYOFF_NAME_CHARS, MAX_PAYOFFS, PAYOFF_ROLES } from "../../shared/payoffs";
import { AddItem } from "./AddItem";

interface Props {
  /** The novel's clues, secrets and promises; null when they couldn't be loaded. */
  payoffs: Payoff[] | null;
  /** What this card does for each item it carries. */
  marks: ScenePayoff[];
  /** The items some other card plants. One of these starts as a reminder here, and any other as planted. */
  planted: ReadonlySet<string>;
  offline: boolean;
  /** The card or an item is being saved. */
  busy: boolean;
  onChange: (marks: ScenePayoff[]) => void;
  /** Make an item and mark the card with it. Rejects with the reason when it can't. */
  onAdd: (name: string) => Promise<void>;
}

/** The card editor's Plants and payoffs: a line for each item the card carries, with what the scene does for it. */
export function ScenePayoffsEditor({ payoffs, marks, planted, offline, busy, onChange, onAdd }: Props) {
  const section = useRef<HTMLFieldSetElement>(null);
  // Removing a line takes its button away, so focus goes to the next line, or to adding one.
  const refocus = useRef<string[]>([]);
  useLayoutEffect(() => {
    for (const name of refocus.current.splice(0)) {
      const control = section.current?.querySelector<HTMLElement>(`[data-control="${name}"]:not(:disabled)`);
      if (control) return control.focus();
    }
  });
  const carried = marks.flatMap((mark) => {
    const item = payoffs?.find(({ id }) => id === mark.id);
    return item ? [{ ...mark, item }] : [];
  });
  const others = (payoffs ?? []).filter(({ id }) => !marks.some((mark) => mark.id === id));
  const mark = (id: string) => onChange([...marks, { id, role: planted.has(id) ? "remind" : "plant" }]);
  const remove = (index: number) => {
    const next = carried[index + 1] ?? carried[index - 1];
    refocus.current = [...(next ? [`${next.id}:role`] : []), "new", "choose"];
    onChange(marks.filter(({ id }) => id !== carried[index].id));
  };

  return (
    <fieldset className="scene-threads scene-payoffs" ref={section}>
      <legend>Plants and payoffs</legend>
      {payoffs === null ? <p className="scene-meta">Plants and payoffs didn't load. Close Scenes and open it again to change them.</p> : <>
        {carried.length > 0 && (
          <ul>
            {carried.map(({ id, role, item }, i) => (
              <li key={id}>
                <span title={item.note || undefined}>{item.name}</span>
                <select aria-label={`What this scene does for ${item.name}`} data-control={`${id}:role`} value={role} disabled={busy}
                  onChange={(e) => onChange(marks.map((m) => m.id === id ? { id, role: e.target.value as PayoffRole } : m))}>
                  {PAYOFF_ROLES.map((option) => <option key={option.role} value={option.role}>{option.label}</option>)}
                </select>
                <button type="button" className="btn btn-quiet" disabled={busy} aria-label={`Remove ${item.name} from this card`} onClick={() => remove(i)}>Remove</button>
              </li>
            ))}
          </ul>
        )}
        {others.length > 0 && (
          <select aria-label="Choose one from this novel" data-control="choose" value="" disabled={busy} onChange={(e) => mark(e.target.value)}>
            <option value="">Choose one from this novel…</option>
            {others.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select>
        )}
        <AddItem count={payoffs.length} max={MAX_PAYOFFS} maxChars={MAX_PAYOFF_NAME_CHARS} offline={offline} busy={busy} onAdd={onAdd} words={{
          field: "New clue, secret or promise", hint: "A clue or a secret", button: "Add one", offline: "Reconnect to add one.",
          full: `This novel has ${MAX_PAYOFFS} plants and payoffs, the most it can hold.`,
        }} />
      </>}
    </fieldset>
  );
}

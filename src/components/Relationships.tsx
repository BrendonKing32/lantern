import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { BIBLE_KINDS, type EntryRelationship, type GuideEntry, type SeriesEntry } from "../../shared/types";
import { entryNames, lineText, MAX_RELATIONSHIP_LABEL_CHARS, relationshipLines, type RelationshipLine } from "../../shared/relationships";
import { describeError } from "../api";
import { mayLeave, useLeaveGuard } from "../leaveGuard";
import { KIND_LABEL } from "./BibleView";
import type { RelationshipActions } from "./useRelationships";

type Line = RelationshipLine<EntryRelationship>;

/** Lines the peek and the reference pane show before "and 4 more". */
const PEEK_LINES = 6;

/** "sister of Tom Hale", with the name a button that shows that entry. */
export function LineText({ line, onShow }: { line: Line; onShow: (entryId: string) => void }) {
  return (
    <>
      {line.before}
      <button type="button" className="relationship-name" onClick={() => onShow(line.other.id)}>{line.other.name}</button>
      {line.after}
    </>
  );
}

/** Marks a series' line in a novel, where it's read-only. */
export const FromSeries = () => <span className="relationship-owner"> series</span>;

/** An entry's relationships to read, for the link peek and the reference pane. */
export function PeekRelationships({ entryId, relationships, entries, onShow, onMore }: {
  entryId: string;
  relationships: EntryRelationship[];
  /** Every entry of the novel's guide and its series'. */
  entries: GuideEntry[];
  onShow: (entryId: string) => void;
  /** Open the entry in the novel's Story Guide, which lists them all. */
  onMore: () => void;
}) {
  const lines = relationshipLines(entryId, relationships, entryNames(entries));
  if (!lines.length) return null;
  return (
    <>
      <ul className="relationship-list peek-relationships" aria-label="Relationships">
        {lines.slice(0, PEEK_LINES).map((line) => (
          <li key={line.relationship.id}><span className="relationship-text">
            <LineText line={line} onShow={onShow} />
            {line.relationship.owner === "series" && <FromSeries />}
          </span></li>
        ))}
      </ul>
      {lines.length > PEEK_LINES && (
        <button type="button" className="btn btn-quiet peek-more" onClick={onMore}>and {lines.length - PEEK_LINES} more</button>
      )}
    </>
  );
}

/** The words being written: for a new relationship from this entry, or for one that has an `id`. */
interface Draft { id: string | null; from: string; to: string; label: string; back: string }

interface Props {
  entry: GuideEntry;
  /** The guide this is in. Another guide's relationships are read-only here. */
  guide: EntryRelationship["owner"];
  relationships: EntryRelationship[];
  actions: RelationshipActions;
  /** The entries of the guide itself, and of the series a novel is in. */
  entries: GuideEntry[];
  seriesEntries?: SeriesEntry[];
  seriesTitle?: string;
  /** False on a series entry's card in a novel: a novel's relationships start at its own entries. */
  canAdd?: boolean;
  offline: boolean;
  onShow: (entryId: string) => void;
  /** Show the entry on the map, where the guide has one. */
  onMap?: () => void;
}

/** An entry's **Relationships**: other entries it's joined to, in the writer's words. Key it by the entry. */
export function Relationships({ entry, guide, relationships, actions, entries, seriesEntries = [], seriesTitle, canAdd = true, offline, onShow, onMap }: Props) {
  const names = useMemo(() => entryNames([...entries, ...seriesEntries]), [entries, seriesEntries]);
  const lines = relationshipLines(entry.id, relationships, names);
  const [draft, setDraft] = useState<Draft | null>(null);
  const stored = draft?.id ? lines.find((l) => l.relationship.id === draft.id)?.relationship : undefined;
  // Its form goes with a relationship that was removed somewhere else.
  const editing = draft && (draft.id === null || stored) ? draft : null;
  const [removed, setRemoved] = useState<{ line: Line; text: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const section = useRef<HTMLElement>(null);
  // The control to focus once a change is on screen.
  const refocus = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (busy || !refocus.current) return;
    const control = section.current?.querySelector<HTMLElement>(`[data-control="${refocus.current}"]:not(:disabled)`);
    refocus.current = null;
    control?.focus();
  });

  const nameOf = (id: string) => names.get(id) ?? "";
  const written = editing && (stored
    ? editing.label !== stored.label || editing.back !== stored.back_label
    : editing.label.trim() || editing.back.trim());
  useLeaveGuard(written
    ? `Leave without saving? What you wrote about how “${entry.name}” is related will be lost.` : null);

  const others = entries.filter((e) => e.id !== entry.id);
  const otherSeries = seriesEntries.filter((e) => e.id !== entry.id);

  /** One change at a time. */
  const change = async (work: () => Promise<string>) => {
    if (working.current || offline) return;
    working.current = true;
    setBusy(true);
    setError(null);
    try {
      refocus.current = await work();
    } catch (e) {
      setError(describeError(e));
    } finally {
      working.current = false;
      setBusy(false);
    }
  };

  const open = (next: Draft) => {
    if (!mayLeave()) return;
    setError(null);
    setDraft(next);
  };
  const close = () => {
    refocus.current = editing?.id ? `edit:${editing.id}` : "add";
    setDraft(null);
    setError(null);
  };
  const save = () => {
    if (!editing) return;
    const label = editing.label.trim();
    const backLabel = editing.back.trim();
    if (!label || !editing.to) return;
    if (!stored) {
      return void change(async () => {
        await actions.add({ from: editing.from, to: editing.to, label, backLabel });
        setDraft(null);
        return "add";
      });
    }
    // Only what changed, so an edit made elsewhere to the other label stays.
    const patch = { ...(label === stored.label ? {} : { label }), ...(backLabel === stored.back_label ? {} : { backLabel }) };
    if (!Object.keys(patch).length) return close();
    void change(async () => {
      await actions.edit(stored.id, patch);
      setDraft(null);
      return `edit:${stored.id}`;
    });
  };
  const remove = (line: Line) => void change(async () => {
    await actions.remove(line.relationship.id);
    setRemoved((list) => [...list, { line, text: lineText(line) }]);
    return `undo:${line.relationship.id}`;
  });
  const undo = ({ relationship }: Line) => void change(async () => {
    const { from, to, label, back_label } = relationship;
    const made = await actions.add({ from, to, label, backLabel: back_label });
    setRemoved((list) => list.filter((r) => r.line.relationship.id !== relationship.id));
    return `edit:${made.id}`;
  });

  if (!canAdd && !lines.length && !removed.length) return null;

  const form = editing && (
    <form
      className="relationship-form"
      aria-label={stored ? "Edit relationship" : "New relationship"}
      onSubmit={(e) => { e.preventDefault(); save(); }}
      onKeyDown={(e) => { if (e.key === "Escape" && !e.nativeEvent.isComposing && !busy) close(); }}
    >
      <div className="relationship-sentence">
        <span>{nameOf(editing.from)} is</span>
        <input
          aria-label={`How ${nameOf(editing.from)} is related`}
          placeholder="such as: sister of"
          maxLength={MAX_RELATIONSHIP_LABEL_CHARS}
          autoFocus
          value={editing.label}
          onChange={(e) => setDraft({ ...editing, label: e.target.value })}
        />
        {stored ? <span>{nameOf(editing.to)}</span> : (
          <select aria-label="Related entry" value={editing.to} onChange={(e) => setDraft({ ...editing, to: e.target.value })}>
            <option value="">Choose an entry…</option>
            {BIBLE_KINDS.map((kind) => <EntryOptions key={kind} label={KIND_LABEL[kind]} entries={others.filter((e) => e.kind === kind)} />)}
            <EntryOptions label={seriesTitle ? `From the series “${seriesTitle}”` : "From the series"} entries={otherSeries} />
          </select>
        )}
      </div>
      <label className="relationship-back">
        {editing.to ? `On ${nameOf(editing.to)}'s card (optional)` : "On the other entry's card (optional)"}
        <span className="relationship-sentence">
          <input
            placeholder="such as: brother of"
            maxLength={MAX_RELATIONSHIP_LABEL_CHARS}
            value={editing.back}
            onChange={(e) => setDraft({ ...editing, back: e.target.value })}
          />
          <span>{nameOf(editing.from)}</span>
        </span>
      </label>
      <div className="relationship-form-actions">
        <button className="btn" disabled={offline || busy || !editing.label.trim() || !editing.to}>{stored ? "Save" : "Add"}</button>
        <button type="button" className="btn btn-quiet" disabled={busy} onClick={close}>Cancel</button>
      </div>
    </form>
  );

  return (
    <section className="relationships" aria-label="Relationships" ref={section}>
      <div className="relationships-head">
        <h3>Relationships</h3>
        {onMap && lines.length > 0 && <button type="button" className="btn btn-quiet" onClick={onMap}>See on the map</button>}
      </div>
      {offline && <p className="bible-note">Offline: relationships can be read but not changed.</p>}
      {lines.length > 0 && (
        <ul className="relationship-list">
          {lines.map((line) => {
            const { id, owner, from, to, label, back_label } = line.relationship;
            if (editing?.id === id) return <li key={id}>{form}</li>;
            return (
              <li key={id}>
                <span className="relationship-text">
                  <LineText line={line} onShow={onShow} />
                  {owner !== guide && <FromSeries />}
                </span>
                {owner === guide && (
                  <span className="relationship-actions">
                    <button type="button" className="btn btn-quiet" data-control={`edit:${id}`} disabled={offline || busy}
                      aria-label={`Edit ${lineText(line)}`} onClick={() => open({ id, from, to, label, back: back_label })}>Edit</button>
                    <button type="button" className="btn btn-quiet" disabled={offline || busy}
                      aria-label={`Remove ${lineText(line)}`} onClick={() => remove(line)}>Remove</button>
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <div role="status">
        {removed.map(({ line, text }) => (
          <p key={line.relationship.id} className="relationship-removed">
            <span className="relationship-text">Removed “{text}”.</span>
            <button type="button" className="btn btn-quiet" data-control={`undo:${line.relationship.id}`} disabled={offline || busy}
              aria-label={`Undo removing ${text}`} onClick={() => undo(line)}>Undo</button>
          </p>
        ))}
      </div>
      {editing && !stored && form}
      {error && <p className="bible-note bible-error" role="alert">{error}</p>}
      {canAdd && !(editing && !stored) && (others.length + otherSeries.length > 0 ? (
        <button type="button" className="btn btn-quiet relationship-add" data-control="add" disabled={offline || busy}
          onClick={() => open({ id: null, from: entry.id, to: "", label: "", back: "" })}>
          Add a relationship
        </button>
      ) : <p className="bible-note">Add another entry to say how the two are related.</p>)}
    </section>
  );
}

export function EntryOptions({ label, entries }: { label: string; entries: GuideEntry[] }) {
  if (!entries.length) return null;
  return <optgroup label={label}>{entries.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</optgroup>;
}

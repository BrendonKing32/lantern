import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { BIBLE_KINDS, type EntryRelationship, type GuideEntry, type SeriesEntry } from "../../shared/types";
import {
  type ChapterPlaces, endsBeforeStart, entryNames, holdsIn, lineText, MAX_RELATIONSHIP_LABEL_CHARS, relationshipLines, type RelationshipLine,
} from "../../shared/relationships";
import { describeError } from "../api";
import { mayLeave, useLeaveGuard } from "../leaveGuard";
import { KIND_LABEL } from "./BibleView";
import type { RelationshipActions } from "./useRelationships";

type Line = RelationshipLine<EntryRelationship>;

/** Lines the peek and the reference pane show before "and 4 more". */
const PEEK_LINES = 6;

/** "sister of Tom Hale, from chapter 3, Arrival", with the name a button that shows that entry. */
export function LineText({ line, onShow }: { line: Line; onShow: (entryId: string) => void }) {
  return (
    <>
      {line.before}
      <button type="button" className="relationship-name" onClick={() => onShow(line.other.id)}>{line.other.name}</button>
      {line.after}{line.held}
    </>
  );
}

/** Marks a series' line in a novel, where it's read-only. */
export const FromSeries = () => <span className="relationship-owner"> series</span>;

const OTHER_WAY_ROUND = "These chapters are now the other way round.";

/**
 * An entry's relationships to read, for the link peek and the reference pane. With a chapter open
 * in Write, those that hold there come first and the others are **At other times**.
 */
export function PeekRelationships({ entryId, relationships, entries, chapters, openChapterId, onShow, onMore }: {
  entryId: string;
  relationships: EntryRelationship[];
  /** Every entry of the novel's guide and its series'. */
  entries: GuideEntry[];
  chapters: ChapterPlaces;
  openChapterId?: string;
  onShow: (entryId: string) => void;
  /** Open the entry in the novel's Story Guide, which lists them all. */
  onMore: () => void;
}) {
  const otherTimes = useId();
  const lines = relationshipLines(entryId, relationships, entryNames(entries), chapters);
  if (!lines.length) return null;
  const holds = (line: Line) => openChapterId === undefined || holdsIn(line.relationship, openChapterId, chapters);
  const here = lines.filter(holds).slice(0, PEEK_LINES);
  const others = lines.filter((line) => !holds(line)).slice(0, PEEK_LINES - here.length);
  const item = (line: Line) => (
    <li key={line.relationship.id}><span className="relationship-text">
      <LineText line={line} onShow={onShow} />
      {line.relationship.owner === "series" && <FromSeries />}
      {endsBeforeStart(line.relationship, chapters) && <span className="relationship-note"> {OTHER_WAY_ROUND}</span>}
    </span></li>
  );
  return (
    <>
      {here.length > 0 && <ul className="relationship-list peek-relationships" aria-label="Relationships">{here.map(item)}</ul>}
      {others.length > 0 && (
        <>
          <h4 className="peek-other-times" id={otherTimes}>At other times</h4>
          <ul className="relationship-list peek-relationships" aria-labelledby={otherTimes}>{others.map(item)}</ul>
        </>
      )}
      {lines.length > PEEK_LINES && (
        <button type="button" className="btn btn-quiet peek-more" onClick={onMore}>and {lines.length - PEEK_LINES} more</button>
      )}
    </>
  );
}

/** The words being written: for a new relationship from this entry, or for one that has an `id`. */
interface Draft {
  id: string | null; from: string; to: string; label: string; back: string;
  /** The chapters it holds from and until, or "" for none. */
  fromChapter: string; untilChapter: string;
}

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
  /** The novel's chapters. Left out in a series guide, whose relationships always hold. */
  chapters?: ChapterPlaces;
  /** False on a series entry's card in a novel: a novel's relationships start at its own entries. */
  canAdd?: boolean;
  offline: boolean;
  onShow: (entryId: string) => void;
  /** Show the entry on the map, where the guide has one. */
  onMap?: () => void;
}

/** An entry's **Relationships**: other entries it's joined to, in the writer's words. Key it by the entry. */
export function Relationships({ entry, guide, relationships, actions, entries, seriesEntries = [], seriesTitle, chapters, canAdd = true, offline, onShow, onMap }: Props) {
  const names = useMemo(() => entryNames([...entries, ...seriesEntries]), [entries, seriesEntries]);
  const lines = relationshipLines(entry.id, relationships, names, chapters);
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
      || editing.fromChapter !== (stored.from_chapter_id ?? "") || editing.untilChapter !== (stored.until_chapter_id ?? "")
    : editing.label.trim() || editing.back.trim() || editing.fromChapter || editing.untilChapter);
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
    const [fromChapterId, untilChapterId] = [editing.fromChapter || null, editing.untilChapter || null];
    if (!stored) {
      return void change(async () => {
        await actions.add({ from: editing.from, to: editing.to, label, backLabel, ...(chapters ? { fromChapterId, untilChapterId } : {}) });
        setDraft(null);
        return "add";
      });
    }
    // Only what changed, so an edit made elsewhere to the rest stays, as does a deleted chapter.
    const patch = {
      ...(label === stored.label ? {} : { label }), ...(backLabel === stored.back_label ? {} : { backLabel }),
      ...(fromChapterId === (stored.from_chapter_id ?? null) ? {} : { fromChapterId }),
      ...(untilChapterId === (stored.until_chapter_id ?? null) ? {} : { untilChapterId }),
    };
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
    // A chapter that no longer counts can't be set again: a deleted one, or two the other way round.
    const counts = (id: string | null) => id && chapters?.has(id) && !endsBeforeStart(relationship, chapters) ? id : null;
    const made = await actions.add({
      from, to, label, backLabel: back_label,
      ...(chapters ? { fromChapterId: counts(relationship.from_chapter_id), untilChapterId: counts(relationship.until_chapter_id) } : {}),
    });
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
      {chapters && (
        <details className="relationship-when" open={Boolean(stored?.from_chapter_id || stored?.until_chapter_id)}>
          <summary>When does it hold?</summary>
          <div className="relationship-chapters">
            <ChapterChoice label="From" open="The start of the book" value={editing.fromChapter} chapters={chapters}
              onChange={(fromChapter) => setDraft({ ...editing, fromChapter })} />
            <ChapterChoice label="Until" open="The end of the book" value={editing.untilChapter} chapters={chapters}
              onChange={(untilChapter) => setDraft({ ...editing, untilChapter })} />
          </div>
        </details>
      )}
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
            const { id, owner, from, to, label, back_label, from_chapter_id, until_chapter_id } = line.relationship;
            const edit = () => open({
              id, from, to, label, back: back_label, fromChapter: from_chapter_id ?? "", untilChapter: until_chapter_id ?? "",
            });
            if (editing?.id === id) return <li key={id}>{form}</li>;
            return (
              <li key={id}>
                <span className="relationship-text">
                  <LineText line={line} onShow={onShow} />
                  {owner !== guide && <FromSeries />}
                  {chapters && endsBeforeStart(line.relationship, chapters) && (
                    <span className="relationship-note"> {OTHER_WAY_ROUND}{" "}
                      <button type="button" className="relationship-name" disabled={offline || busy}
                        aria-label={`Edit the chapters of ${lineText(line)}`} onClick={edit}>Edit</button>
                    </span>
                  )}
                </span>
                {owner === guide && (
                  <span className="relationship-actions">
                    <button type="button" className="btn btn-quiet" data-control={`edit:${id}`} disabled={offline || busy}
                      aria-label={`Edit ${lineText(line)}`} onClick={edit}>Edit</button>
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
          onClick={() => open({ id: null, from: entry.id, to: "", label: "", back: "", fromChapter: "", untilChapter: "" })}>
          Add a relationship
        </button>
      ) : <p className="bible-note">Add another entry to say how the two are related.</p>)}
    </section>
  );
}

function ChapterChoice({ label, open, value, chapters, onChange }: {
  label: string;
  /** What having no chapter on this side means. */
  open: string;
  value: string;
  chapters: ChapterPlaces;
  onChange: (id: string) => void;
}) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{open}</option>
        {value && !chapters.has(value) && <option value={value}>A deleted chapter</option>}
        {[...chapters].map(([chapter, { number, title }]) => <option key={chapter} value={chapter}>{number}. {title}</option>)}
      </select>
    </div>
  );
}

export function EntryOptions({ label, entries }: { label: string; entries: GuideEntry[] }) {
  if (!entries.length) return null;
  return <optgroup label={label}>{entries.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</optgroup>;
}

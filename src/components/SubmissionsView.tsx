import { useCallback, useEffect, useRef, useState } from "react";
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { RECIPIENT_KINDS, type Dialect, type ProjectSummary, type Recipient, type RecipientFields, type RecipientKind, type SampleUnit } from "../../shared/types";
import { DEFAULT_RESPONSE_DAYS } from "../../shared/recipients";
import { api, describeError } from "../api";
import { cache } from "../local";
import { LetterEditor } from "./LetterEditor";
import { SubmissionsTab, type RecordRequest } from "./SubmissionsTab";
import { KIND_NAMES, OFFLINE_RECIPIENTS, blankRecipient, replyControls, submitHref, toDays, wantsLine } from "../recipients";

interface Props {
  projectId: string;
  /** The novel's title and dialect, for letters' exports and grammar. */
  novelTitle?: string;
  dialect?: Dialect;
  offline: boolean;
  /** Open a milestone's comparison, from a submission's What was sent. */
  onOpenMilestone?: (milestoneId: string) => void;
  onOverdue?: (count: number) => void;
  /** The letter a search result opened. */
  foundLetter?: string;
}

type Tab = "submissions" | "where" | "letters";

/** The novel's submissions: for now, the **Where to submit** list. */
export function SubmissionsView({ projectId, novelTitle = "", dialect = "american", offline, onOpenMilestone = () => {}, onOverdue, foundLetter }: Props) {
  const [tab, setTab] = useState<Tab>(foundLetter ? "letters" : "submissions");
  const [record, setRecord] = useState<RecordRequest | null>(null);
  const recordOpened = useCallback(() => setRecord(null), []);
  const [recipients, setRecipientsState] = useState<Recipient[] | null>(null);
  const [cached, setCached] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Recipient | "new" | null>(null);
  const [copying, setCopying] = useState(false);
  const locked = offline || cached;

  const setRecipients = (list: Recipient[]) => {
    setRecipientsState(list);
    void cache.setRecipients(projectId, list).catch(() => {});
  };

  useEffect(() => {
    let live = true;
    setRecipientsState(null);
    api
      .recipients(projectId)
      .then((list) => {
        if (!live) return;
        setCached(false);
        setRecipients(list);
      })
      .catch(async (err) => {
        const list = await cache.recipients(projectId).catch(() => null);
        if (!live) return;
        if (list) {
          setCached(true);
          setRecipientsState(list);
        } else setLoadError(describeError(err));
      });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, offline]);

  const run = async (action: () => Promise<unknown>) => {
    setError(null);
    try {
      await action();
      return true;
    } catch (err) {
      setError(describeError(err));
      return false;
    }
  };

  const reorder = (ids: string[]) => {
    if (!recipients || locked) return;
    const before = recipients;
    const byId = new Map(recipients.map((r) => [r.id, r]));
    setRecipients(ids.map((id, position) => ({ ...byId.get(id)!, position })));
    void run(() => api.reorderRecipients(projectId, ids)).then((ok) => {
      if (!ok) setRecipients(before);
    });
  };

  return (
    <section className="submissions view-page" aria-label="Submissions">
      <h2 className="view-title">Submissions</h2>
      <SubmissionTabs tab={tab} onTab={setTab} />
      {tab === "letters" ? (
        <LetterEditor projectId={projectId} novelTitle={novelTitle} dialect={dialect} offline={offline} startAt={foundLetter} />
      ) : tab === "submissions" && recipients ? (
        <SubmissionsTab
          projectId={projectId}
          novelTitle={novelTitle}
          offline={offline}
          recipients={recipients}
          record={record}
          onRecordOpened={recordOpened}
          onAddRecipient={() => setTab("where")}
          onOpenMilestone={onOpenMilestone}
          onOverdue={onOverdue}
        />
      ) : !recipients ? (
        loadError ? (
          <div className="screen-message" role="alert">
            <p>The submission list didn't load.</p>
            <p className="screen-message-detail">{loadError}</p>
          </div>
        ) : (
          <div className="screen-message">Loading the submission list…</div>
        )
      ) : (
      <>
      <WhereToSubmit
        recipients={recipients}
        locked={locked}
        error={error}
        onAdd={() => setEditing("new")}
        onCopy={() => setCopying(true)}
        onOpen={setEditing}
        onReorder={reorder}
        onRecord={(r) => {
          setRecord({ recipientId: r.id });
          setTab("submissions");
        }}
      />
      </>
      )}
      {editing && (
        <RecipientForm
          recipient={editing === "new" ? null : editing}
          locked={locked}
          onClose={() => setEditing(null)}
          onSave={async (fields) => {
            const ok = await run(async () => {
              if (editing === "new") {
                const added = await api.createRecipient(projectId, fields);
                setRecipients([...(recipients ?? []), added]);
              } else {
                const saved = await api.updateRecipient(editing.id, fields);
                setRecipients((recipients ?? []).map((r) => (r.id === saved.id ? saved : r)));
              }
            });
            if (ok) setEditing(null);
            return ok;
          }}
          onDelete={async (r) => {
            if (!confirm(`Remove ${r.name} from this novel's list?`)) return;
            if (await run(() => api.deleteRecipient(r.id))) {
              setRecipients((recipients ?? []).filter((x) => x.id !== r.id));
              setEditing(null);
            }
          }}
        />
      )}
      {copying && (
        <CopyDialog
          projectId={projectId}
          onClose={() => setCopying(false)}
          onCopy={async (from, ids) => {
            const ok = await run(async () => {
              const copies = await api.copyRecipients(projectId, from, ids);
              setRecipients([...(recipients ?? []), ...copies]);
            });
            if (ok) setCopying(false);
          }}
        />
      )}
    </section>
  );
}

export function SubmissionTabs({ tab, onTab }: { tab: Tab; onTab: (tab: Tab) => void }) {
  return (
    <div className="submissions-tabs" role="tablist" aria-label="Submissions">
      {([["submissions", "Submissions"], ["where", "Where to submit"], ["letters", "Query and synopsis"]] as const).map(([id, label]) => (
        <button key={id} className={`btn btn-quiet${tab === id ? " is-on" : ""}`} role="tab" aria-selected={tab === id} onClick={() => onTab(id)}>
          {label}
        </button>
      ))}
    </div>
  );
}

interface WhereProps {
  recipients: Recipient[];
  locked: boolean;
  error: string | null;
  onAdd: () => void;
  onCopy: () => void;
  onOpen: (r: Recipient) => void;
  onReorder: (ids: string[]) => void;
  onRecord?: (r: Recipient) => void;
}

/** The **Where to submit** tab: what's on the list, and the ways to add to it. */
export function WhereToSubmit({ recipients, locked, error, onAdd, onCopy, onOpen, onReorder, onRecord }: WhereProps) {
  return (
    <>
      <div className="submissions-bar">
        <button className="btn btn-lamp" disabled={locked} onClick={onAdd}>
          Add
        </button>
        <button className="btn btn-quiet" disabled={locked} onClick={onCopy}>
          Copy from another novel
        </button>
        {locked && <span className="submissions-note">{OFFLINE_RECIPIENTS}</span>}
      </div>
      {error && (
        <p className="submissions-note bible-error" role="alert">
          {error}
        </p>
      )}
      {recipients.length === 0 ? (
        <p className="submissions-empty">
          Keep the agents, publishers and magazines you might send this novel to. <strong>Add</strong> one, or{" "}
          <strong>Copy from another novel</strong>.
        </p>
      ) : (
        <RecipientList recipients={recipients} locked={locked} onOpen={onOpen} onReorder={onReorder} onRecord={onRecord} />
      )}
    </>
  );
}

interface ListProps {
  recipients: Recipient[];
  locked: boolean;
  onOpen: (r: Recipient) => void;
  onReorder: (ids: string[]) => void;
  onRecord?: (r: Recipient) => void;
}

export function RecipientList({ recipients, locked, onOpen, onReorder, onRecord }: ListProps) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const ids = recipients.map((r) => r.id);
  const dragEnd = ({ active, over }: DragEndEvent) => {
    if (locked || !over || active.id === over.id) return;
    onReorder(arrayMove(ids, ids.indexOf(String(active.id)), ids.indexOf(String(over.id))));
  };
  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={dragEnd}>
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        <ol className="recipients" aria-label="Where to submit (drag to reorder)">
          {recipients.map((r) => (
            <RecipientRow key={r.id} recipient={r} locked={locked} onOpen={onOpen} onRecord={onRecord} />
          ))}
        </ol>
      </SortableContext>
    </DndContext>
  );
}

function RecipientRow({ recipient: r, locked, onOpen, onRecord }: { recipient: Recipient; locked: boolean; onOpen: (r: Recipient) => void; onRecord?: (r: Recipient) => void }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: r.id, disabled: locked });
  const href = submitHref(r.submit_at);
  const wants = wantsLine(r);
  return (
    <li
      ref={setNodeRef}
      className={`recipient${r.closed ? " is-closed" : ""}`}
      style={{ transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.6 : undefined }}
    >
      <button className="icon-btn recipient-handle" aria-label={`Reorder ${r.name}`} disabled={locked} {...attributes} {...listeners}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="6" cy="4" r="1" /><circle cx="10" cy="4" r="1" /><circle cx="6" cy="8" r="1" /><circle cx="10" cy="8" r="1" /><circle cx="6" cy="12" r="1" /><circle cx="10" cy="12" r="1" /></svg>
      </button>
      <button className="recipient-open" onClick={() => onOpen(r)}>
        <span className="recipient-name">{r.name}</span>
        <span className="recipient-meta">{[r.organisation, KIND_NAMES[r.kind]].filter(Boolean).join(" · ")}</span>
        {wants && <span className="recipient-wants">{wants}</span>}
        {r.closed && <span className="recipient-wants">Closed to submissions</span>}
      </button>
      {r.submit_at && (
        <span className="recipient-where">
          {href ? (
            <a href={href} target={href.startsWith("https:") ? "_blank" : undefined} rel="noopener noreferrer">
              {r.submit_at}
            </a>
          ) : (
            r.submit_at
          )}
        </span>
      )}
      {onRecord && (
        <button className="btn btn-quiet recipient-record" disabled={locked} onClick={() => onRecord(r)}>
          Record a submission
        </button>
      )}
    </li>
  );
}

interface FormProps {
  recipient: Recipient | null;
  locked: boolean;
  onClose: () => void;
  onSave: (fields: RecipientFields) => Promise<boolean>;
  onDelete: (r: Recipient) => void;
}

export function RecipientForm({ recipient, locked, onClose, onSave, onDelete }: FormProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const start = recipient ?? blankRecipient();
  const [f, setF] = useState<RecipientFields>(start);
  const [amount, setAmount] = useState(start.sample_amount ? String(start.sample_amount) : "");
  const [replyAmount, setReplyAmount] = useState(() => replyControls(start.response_days)[0]);
  const [replyUnit, setReplyUnit] = useState(() => replyControls(start.response_days)[1]);
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<RecipientFields>) => setF((current) => ({ ...current, ...patch }));

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);

  const changeKind = (kind: RecipientKind) => {
    set({ kind });
    // A new recipient takes the usual reply time for its kind until the writer sets one.
    if (!recipient) {
      const [amount, unit] = replyControls(DEFAULT_RESPONSE_DAYS[kind]);
      setReplyAmount(amount);
      setReplyUnit(unit);
    }
  };

  const sampleAmount = f.sample_unit ? Number(amount) : null;
  const sampleMissing = f.sample_unit !== "" && !(Number.isInteger(sampleAmount) && sampleAmount! >= 1);
  const submit = async () => {
    if (!f.name.trim() || sampleMissing || locked) return;
    setBusy(true);
    try {
      await onSave({
        ...f,
        name: f.name.trim(),
        sample_amount: f.sample_unit ? sampleAmount : null,
        response_days: toDays(replyAmount, replyUnit),
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog ref={ref} className="share-dialog recipient-form" onClose={onClose} aria-labelledby="recipient-title">
      <form
        method="dialog"
        className="share-dialog-body"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <h2 id="recipient-title">{recipient ? recipient.name : "Add to where to submit"}</h2>
        <fieldset disabled={locked} className="recipient-fields">
          <label>
            Kind
            <select value={f.kind} onChange={(e) => changeKind(e.target.value as RecipientKind)}>
              {RECIPIENT_KINDS.map((k) => (
                <option key={k} value={k}>
                  {KIND_NAMES[k]}
                </option>
              ))}
            </select>
          </label>
          <label>
            Name
            <input required maxLength={200} value={f.name} placeholder="The agent or the publication" onChange={(e) => set({ name: e.target.value })} />
          </label>
          <label>
            Agency or imprint
            <input maxLength={300} value={f.organisation} onChange={(e) => set({ organisation: e.target.value })} />
          </label>
          <label>
            Where to submit
            <input maxLength={300} value={f.submit_at} placeholder="A web address, an email address or a note" onChange={(e) => set({ submit_at: e.target.value })} />
          </label>
          <fieldset className="recipient-wants-fields">
            <legend>What they want</legend>
            <label className="recipient-check">
              <input type="checkbox" checked={f.wants_query} onChange={(e) => set({ wants_query: e.target.checked })} /> Query letter
            </label>
            <label className="recipient-check">
              <input type="checkbox" checked={f.wants_synopsis} onChange={(e) => set({ wants_synopsis: e.target.checked })} /> Synopsis
            </label>
            <div className="recipient-sample">
              <label>
                Sample
                <select value={f.sample_unit} onChange={(e) => set({ sample_unit: e.target.value as SampleUnit })}>
                  <option value="">None</option>
                  <option value="chapters">Chapters</option>
                  <option value="pages">Pages</option>
                  <option value="words">Words</option>
                </select>
              </label>
              {f.sample_unit && (
                <label>
                  How many
                  <input type="number" min={1} max={1_000_000} step={1} required value={amount} onChange={(e) => setAmount(e.target.value)} />
                </label>
              )}
            </div>
          </fieldset>
          <div className="recipient-sample">
            <label>
              Usually replies in
              <input type="number" min={1} step={1} value={replyAmount} placeholder="Unknown" onChange={(e) => setReplyAmount(e.target.value)} />
            </label>
            <label>
              <span className="visually-hidden">Weeks or days</span>
              <select value={replyUnit} aria-label="Weeks or days" onChange={(e) => setReplyUnit(e.target.value as "weeks" | "days")}>
                <option value="weeks">weeks</option>
                <option value="days">days</option>
              </select>
            </label>
          </div>
          <label className="recipient-check">
            <input type="checkbox" checked={f.no_reply_means_no} onChange={(e) => set({ no_reply_means_no: e.target.checked })} /> No reply means no
          </label>
          <label className="recipient-check">
            <input type="checkbox" checked={f.exclusive} onChange={(e) => set({ exclusive: e.target.checked })} /> Wants an exclusive
          </label>
          <label className="recipient-check">
            <input type="checkbox" checked={f.closed} onChange={(e) => set({ closed: e.target.checked })} /> Closed to submissions
          </label>
          <label>
            Notes
            <textarea maxLength={20_000} value={f.notes} placeholder="Guidelines, what they like, who they represent…" onChange={(e) => set({ notes: e.target.value })} />
          </label>
        </fieldset>
        {locked && <p className="submissions-note">{OFFLINE_RECIPIENTS}</p>}
        <div className="export-actions">
          {recipient && (
            <button type="button" className="btn btn-quiet" disabled={locked} onClick={() => onDelete(recipient)}>
              Remove
            </button>
          )}
          <span className="desk-spacer" />
          <button type="button" className="btn btn-quiet" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-lamp" disabled={locked || busy || !f.name.trim() || sampleMissing}>
            {recipient ? "Save" : "Add"}
          </button>
        </div>
      </form>
    </dialog>
  );
}

interface CopyProps {
  projectId: string;
  onClose: () => void;
  onCopy: (fromProjectId: string, ids: string[]) => Promise<void>;
}

/** Every other novel's list, with checkboxes, to copy into this one. */
function CopyDialog({ projectId, onClose, onCopy }: CopyProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const [groups, setGroups] = useState<{ project: ProjectSummary; recipients: Recipient[] }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<{ from: string; ids: Set<string> }>({ from: "", ids: new Set() });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    let live = true;
    api
      .listProjects()
      .then(async (projects) => {
        const others = projects.filter((p) => p.id !== projectId);
        const lists = await Promise.all(others.map((p) => api.recipients(p.id)));
        if (live) setGroups(others.map((project, i) => ({ project, recipients: lists[i] })).filter((g) => g.recipients.length));
      })
      .catch((err) => live && setError(describeError(err)));
    return () => {
      live = false;
    };
  }, [projectId]);

  const toggle = (from: string, id: string, on: boolean) =>
    setChosen((current) => {
      // One novel at a time: choosing from another starts afresh.
      const ids = new Set(current.from === from ? current.ids : []);
      if (on) ids.add(id);
      else ids.delete(id);
      return { from, ids };
    });

  return (
    <dialog ref={ref} className="share-dialog" onClose={onClose} aria-labelledby="copy-recipients-title">
      <form
        method="dialog"
        className="share-dialog-body"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!chosen.ids.size) return;
          setBusy(true);
          try {
            await onCopy(chosen.from, [...chosen.ids]);
          } finally {
            setBusy(false);
          }
        }}
      >
        <h2 id="copy-recipients-title">Copy from another novel</h2>
        {error && (
          <p className="submissions-note bible-error" role="alert">
            {error}
          </p>
        )}
        {!groups && !error && <p className="submissions-note">Looking through your other novels…</p>}
        {groups?.length === 0 && <p className="submissions-note">Your other novels have nobody on their lists yet.</p>}
        {groups?.map((g) => (
          <fieldset key={g.project.id} className="recipient-copy-group">
            <legend>{g.project.title}</legend>
            {g.recipients.map((r) => (
              <label key={r.id} className="recipient-check">
                <input
                  type="checkbox"
                  checked={chosen.from === g.project.id && chosen.ids.has(r.id)}
                  onChange={(e) => toggle(g.project.id, r.id, e.target.checked)}
                />{" "}
                {r.name}
                {r.organisation && <span className="recipient-meta"> · {r.organisation}</span>}
              </label>
            ))}
          </fieldset>
        ))}
        <p className="submissions-note">Copies are separate: changing one doesn't change the other.</p>
        <div className="export-actions">
          <button type="button" className="btn btn-quiet" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-lamp" disabled={busy || !chosen.ids.size}>
            Copy {chosen.ids.size || ""}
          </button>
        </div>
      </form>
    </dialog>
  );
}

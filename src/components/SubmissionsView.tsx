import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { ProjectSummary, Recipient, RecipientKind, RecipientSampleUnit } from "../../shared/types";
import { RECIPIENT_KINDS, RECIPIENT_SAMPLE_UNITS } from "../../shared/types";
import { api, describeError } from "../api";
import { cache } from "../local";
import { loadRecipients } from "../sync";

interface Props {
  projectId: string;
  offline: boolean;
}

const KIND_LABELS: Record<RecipientKind, string> = {
  agent: "Agent",
  publisher: "Publisher",
  magazine: "Magazine",
  competition: "Competition",
  other: "Other",
};

const newRecipient = (): Omit<Recipient, "id" | "project_id" | "position" | "created_at" | "updated_at"> => ({
  kind: "agent",
  name: "",
  organisation: "",
  submit_at: "",
  wants_query: true,
  wants_synopsis: false,
  sample_unit: "",
  sample_amount: null,
  response_days: 56,
  no_reply_means_no: false,
  exclusive: false,
  closed: false,
  notes: "",
});

export function recipientWants(recipient: Recipient): string {
  const items: string[] = [];
  if (recipient.wants_query) items.push("Query");
  if (recipient.wants_synopsis) items.push("Synopsis");
  if (recipient.sample_unit && recipient.sample_amount !== null) {
    const unit = recipient.sample_unit.slice(0, -1);
    items.push(`${recipient.sample_amount} ${unit}${recipient.sample_amount === 1 ? "" : "s"}`);
  }
  const response = recipient.response_days === null
    ? ""
    : recipient.response_days % 7 === 0
      ? `usually ${recipient.response_days / 7} ${recipient.response_days === 7 ? "week" : "weeks"}`
      : `usually ${recipient.response_days} ${recipient.response_days === 1 ? "day" : "days"}`;
  return [items.length ? items.join(", ") : "No materials specified", response].filter(Boolean).join(" · ");
}

export function recipientContact(submitAt: string) {
  const value = submitAt.trim();
  if (/^https:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      if (url.username || url.password) return null;
      return { href: url.href, label: value };
    } catch { return null; }
  }
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return { href: `mailto:${encodeURIComponent(value).replaceAll("%40", "@")}`, label: value };
  return null;
}

export function SubmissionsView({ projectId, offline }: Props) {
  const [recipients, setRecipients] = useState<Recipient[]>([]);
  const [loading, setLoading] = useState(true);
  const [cachedOffline, setCachedOffline] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<ReturnType<typeof newRecipient> | null>(null);
  const [busy, setBusy] = useState(false);
  const [copyOpen, setCopyOpen] = useState(false);
  const [copyProjects, setCopyProjects] = useState<{ project: ProjectSummary; recipients: Recipient[] }[]>([]);
  const [copySelection, setCopySelection] = useState<Record<string, boolean>>({});
  const [responseUnit, setResponseUnit] = useState<"days" | "weeks">("weeks");

  const unavailable = offline || cachedOffline;
  const selected = recipients.find((recipient) => recipient.id === selectedId) ?? null;
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const refresh = async () => {
    setLoading(true);
    try {
      const result = await loadRecipients(projectId);
      setRecipients(result.data);
      setCachedOffline(result.offline);
      setError(null);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { void refresh(); }, [projectId]);
  useEffect(() => {
    const reconnect = () => { void refresh(); };
    window.addEventListener("online", reconnect);
    return () => window.removeEventListener("online", reconnect);
  }, [projectId]);

  const commit = async (next: Recipient[]) => {
    setRecipients(next);
    await cache.setRecipients(projectId, next);
  };

  const create = () => {
    setSelectedId(null);
    setDraft(newRecipient());
    setResponseUnit("weeks");
    setError(null);
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft || unavailable) return;
    setBusy(true);
    setError(null);
    try {
      const data = {
        ...draft,
        response_days: draft.response_days,
        sample_amount: draft.sample_unit ? draft.sample_amount : null,
      };
      if (selected) {
        const updated = await api.updateRecipient(selected.id, data);
        await commit(recipients.map((recipient) => recipient.id === updated.id ? updated : recipient));
      } else {
        const created = await api.createRecipient(projectId, { ...data, name: draft.name, kind: draft.kind });
        await commit([...recipients, created]);
        setSelectedId(created.id);
      }
      setDraft(null);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!selected || unavailable || !confirm(`Remove “${selected.name}” from this novel's list?`)) return;
    setBusy(true);
    try {
      await api.deleteRecipient(selected.id);
      await commit(recipients.filter((recipient) => recipient.id !== selected.id));
      setSelectedId(null);
      setDraft(null);
      setError(null);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  };

  const reorder = async ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id || unavailable) return;
    const ids = recipients.map((recipient) => recipient.id);
    const nextIds = arrayMove(ids, ids.indexOf(String(active.id)), ids.indexOf(String(over.id)));
    setBusy(true);
    try {
      await api.reorderRecipients(projectId, nextIds);
      await commit(nextIds.map((id, position) => ({ ...recipients.find((recipient) => recipient.id === id)!, position })));
    } catch (e) {
      setError(describeError(e));
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const openCopy = async () => {
    setBusy(true);
    setError(null);
    try {
      const projects = (await api.listProjects()).filter((project) => project.id !== projectId);
      const recipientsByProject = await Promise.all(projects.map(async (project) => ({
        project,
        recipients: await api.recipients(project.id),
      })));
      setCopyProjects(recipientsByProject.filter(({ recipients: list }) => list.length));
      setCopySelection({});
      setCopyOpen(true);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    if (unavailable) return;
    setBusy(true);
    try {
      const groups = new Map<string, string[]>();
      for (const [key, checked] of Object.entries(copySelection)) {
        if (!checked) continue;
        const [fromProjectId, recipientId] = key.split(":");
        groups.set(fromProjectId, [...(groups.get(fromProjectId) ?? []), recipientId]);
      }
      const copied: Recipient[] = [];
      for (const [fromId, ids] of groups) copied.push(...await api.copyRecipients(projectId, fromId, ids));
      await commit([...recipients, ...copied]);
      setCopyOpen(false);
      setError(null);
    } catch (e) {
      setError(describeError(e));
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const edit = (recipient: Recipient) => {
    setSelectedId(recipient.id);
    const { id: _id, project_id: _project, position: _position, created_at: _created, updated_at: _updated, ...values } = recipient;
    setDraft(values);
    setResponseUnit(recipient.response_days !== null && recipient.response_days % 7 === 0 ? "weeks" : "days");
    setError(null);
  };

  const patch = <K extends keyof ReturnType<typeof newRecipient>>(key: K, value: ReturnType<typeof newRecipient>[K]) =>
    setDraft((current) => current ? { ...current, [key]: value } : current);

  return (
    <section className="recipient-view" aria-label="Where to submit">
      <header className="recipient-header">
        <div>
          <h1>Submissions</h1>
          <div className="recipient-tabs" role="tablist" aria-label="Submissions sections">
            <button type="button" className="btn btn-quiet" role="tab" aria-selected="false" disabled>Submissions</button>
            <button type="button" className="btn btn-quiet is-on" role="tab" aria-selected="true">Where to submit</button>
            <button type="button" className="btn btn-quiet" role="tab" aria-selected="false" disabled>Query and synopsis</button>
          </div>
        </div>
        <div className="recipient-actions">
          <button type="button" className="btn" onClick={() => void openCopy()} disabled={unavailable || busy}>
            Copy from another novel
          </button>
          <button type="button" className="btn btn-lamp" onClick={create} disabled={unavailable || busy}>Add</button>
        </div>
      </header>
      {unavailable && <p className="offline-note">Changing the list needs a connection.</p>}
      {error && <p className="export-error" role="alert">{error}</p>}
      {loading ? <p className="screen-message">Loading submission contacts…</p> : (
        <div className="recipient-layout">
          <div className="recipient-list-panel">
            {recipients.length === 0 ? (
              <p className="recipient-empty">Keep the agents, publishers and magazines you might send this novel to. <strong>Add</strong> one, or <strong>Copy from another novel</strong>.</p>
            ) : (
              <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={(event) => void reorder(event)}>
                <SortableContext items={recipients.map((recipient) => recipient.id)} strategy={verticalListSortingStrategy}>
                  <ol className="recipient-list" aria-label="Submission contacts (drag to reorder)">
                    {recipients.map((recipient) => <RecipientRow
                      key={recipient.id}
                      recipient={recipient}
                      selected={selectedId === recipient.id}
                      disabled={unavailable || busy}
                      onSelect={() => edit(recipient)}
                    />)}
                  </ol>
                </SortableContext>
              </DndContext>
            )}
          </div>
          {draft && <form className="recipient-form" onSubmit={(event) => void save(event)}>
            <h2>{selected ? selected.name : "Add a submission contact"}</h2>
            <label>Name <input required maxLength={200} value={draft.name} onChange={(e) => patch("name", e.target.value)} /></label>
            <label>Kind <select value={draft.kind} onChange={(e) => {
              const kind = e.target.value as RecipientKind;
              patch("kind", kind);
              if (!selected) {
                const days = kind === "agent" ? 56 : kind === "publisher" || kind === "magazine" ? 90 : null;
                patch("response_days", days);
                setResponseUnit(days !== null && days % 7 === 0 ? "weeks" : "days");
              }
            }}>
              {RECIPIENT_KINDS.map((kind) => <option key={kind} value={kind}>{KIND_LABELS[kind]}</option>)}
            </select></label>
            <label>Organisation <input maxLength={300} value={draft.organisation} onChange={(e) => patch("organisation", e.target.value)} /></label>
            <label>How to submit <input maxLength={300} value={draft.submit_at} onChange={(e) => patch("submit_at", e.target.value)} placeholder="Website, email or guidelines" /></label>
            <fieldset>
              <legend>What they want</legend>
              <label><input type="checkbox" checked={draft.wants_query} onChange={(e) => patch("wants_query", e.target.checked)} /> Query letter</label>
              <label><input type="checkbox" checked={draft.wants_synopsis} onChange={(e) => patch("wants_synopsis", e.target.checked)} /> Synopsis</label>
              <div className="recipient-sample">
                <label>Sample <select value={draft.sample_unit} onChange={(e) => {
                  const unit = e.target.value as RecipientSampleUnit;
                  patch("sample_unit", unit);
                  if (!unit) patch("sample_amount", null);
                }}>
                  <option value="">None</option>
                  {RECIPIENT_SAMPLE_UNITS.filter(Boolean).map((unit) => <option key={unit} value={unit}>{unit}</option>)}
                </select></label>
                {draft.sample_unit && <label>Amount <input type="number" min={1} max={1_000_000} required value={draft.sample_amount ?? ""} onChange={(e) => patch("sample_amount", e.target.value ? Number(e.target.value) : null)} /></label>}
              </div>
            </fieldset>
            <div className="recipient-response">
              <label>Usually replies in <input type="number" min={1} max={responseUnit === "weeks" ? 104 : 730}
                value={draft.response_days === null ? "" : responseUnit === "weeks" ? draft.response_days / 7 : draft.response_days}
                onChange={(e) => patch("response_days", e.target.value ? Number(e.target.value) * (responseUnit === "weeks" ? 7 : 1) : null)} /></label>
              <select aria-label="Response time unit" value={responseUnit} onChange={(e) => {
                setResponseUnit(e.target.value as "days" | "weeks");
              }}>
                <option value="days">days</option><option value="weeks">weeks</option>
              </select>
            </div>
            <label><input type="checkbox" checked={draft.no_reply_means_no} onChange={(e) => patch("no_reply_means_no", e.target.checked)} /> No reply means no</label>
            <label><input type="checkbox" checked={draft.exclusive} onChange={(e) => patch("exclusive", e.target.checked)} /> Exclusive submission</label>
            <label><input type="checkbox" checked={draft.closed} onChange={(e) => patch("closed", e.target.checked)} /> Closed to submissions</label>
            <label>Notes <textarea maxLength={20_000} value={draft.notes} onChange={(e) => patch("notes", e.target.value)} /></label>
            <div className="recipient-form-actions">
              <button className="btn btn-lamp" disabled={unavailable || busy}>{busy ? "Saving…" : "Save"}</button>
              {selected && <button type="button" className="btn" disabled={unavailable || busy} onClick={() => void remove()}>Delete</button>}
              <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => { setDraft(null); setSelectedId(null); }}>Cancel</button>
            </div>
          </form>}
        </div>
      )}
      {copyOpen && <CopyRecipientsDialog
        projects={copyProjects}
        selection={copySelection}
        busy={busy}
        onChange={(key, checked) => setCopySelection((current) => ({ ...current, [key]: checked }))}
        onCopy={() => void copy()}
        onClose={() => setCopyOpen(false)}
      />}
    </section>
  );
}

function RecipientRow({ recipient, selected, disabled, onSelect }: {
  recipient: Recipient; selected: boolean; disabled: boolean; onSelect: () => void;
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id: recipient.id, disabled,
  });
  const link = recipientContact(recipient.submit_at);
  return (
    <li ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }}
      className={`recipient-row${recipient.closed ? " is-closed" : ""}${isDragging ? " is-dragging" : ""}${selected ? " is-selected" : ""}`}>
      <button ref={setActivatorNodeRef} className="chapter-drag icon-btn recipient-drag" {...attributes} {...listeners}
        aria-label={`Reorder ${recipient.name}`} title="Drag to reorder, or use Space and the arrow keys" disabled={disabled}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 3.5v1M11 3.5v1M5 7.5v1M11 7.5v1M5 11.5v1M11 11.5v1" /></svg>
      </button>
      <div className="recipient-content">
        <button type="button" className="recipient-open" aria-pressed={selected} onClick={onSelect}>
        <strong>{recipient.name}</strong>
        <span className="recipient-meta">{recipient.organisation ? `${recipient.organisation} · ` : ""}{KIND_LABELS[recipient.kind]}</span>
        <span className="recipient-wants">{recipientWants(recipient)}</span>
        {recipient.closed && <span className="recipient-closed">Closed to submissions</span>}
        </button>
        {recipient.submit_at && (link
          ? <a href={link.href} target={link.href.startsWith("https:") ? "_blank" : undefined} rel={link.href.startsWith("https:") ? "noopener noreferrer" : undefined}>{link.label}</a>
          : <span className="recipient-contact">{recipient.submit_at}</span>)}
      </div>
    </li>
  );
}

function CopyRecipientsDialog({ projects, selection, busy, onChange, onCopy, onClose }: {
  projects: { project: ProjectSummary; recipients: Recipient[] }[];
  selection: Record<string, boolean>;
  busy: boolean;
  onChange: (key: string, checked: boolean) => void;
  onCopy: () => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const count = Object.values(selection).filter(Boolean).length;
  useEffect(() => {
    if (ref.current && !ref.current.open) ref.current.showModal();
  }, []);
  return <dialog ref={ref} className="export recipient-copy" onClose={onClose} aria-labelledby="recipient-copy-title">
    <h2 id="recipient-copy-title">Copy from another novel</h2>
    {projects.length ? projects.map(({ project, recipients }) => <fieldset key={project.id}>
      <legend>{project.title}</legend>
      {recipients.map((recipient) => {
        const key = `${project.id}:${recipient.id}`;
        return <label key={recipient.id}><input type="checkbox" checked={Boolean(selection[key])} onChange={(e) => onChange(key, e.target.checked)} />
          {recipient.name} · {KIND_LABELS[recipient.kind]}</label>;
      })}
    </fieldset>) : <p>No submission contacts to copy from another novel.</p>}
    <div className="export-actions">
      <button type="button" className="btn btn-lamp" disabled={!count || busy} onClick={onCopy}>Copy selected</button>
      <button type="button" className="btn btn-quiet" disabled={busy} onClick={onClose}>Cancel</button>
    </div>
  </dialog>;
}

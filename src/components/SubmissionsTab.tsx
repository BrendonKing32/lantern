import { useEffect, useRef, useState } from "react";
import { addDays, describeSample, isOpen } from "../../shared/submissions";
import type { Letter, Milestone, Recipient, ReplyKind, Submission } from "../../shared/types";
import { api, describeError, type SubmissionInput } from "../api";
import { cache } from "../local";
import { clearDraft, readDraft } from "../letters";
import { buildSample, sampleEnds, type Sample } from "../sample";
import {
  REPLY_WORDS,
  STATUS_WORDS,
  latestNote,
  openOthers,
  overdue,
  overdueLine,
  shortDay,
  toSend,
  toSendLine,
  totalsLine,
  whatWent,
} from "../submissionText";
import { localDay } from "../when";

export const OFFLINE_SUBMISSIONS = "Recording submissions needs a connection.";

/** What to open the form with: a recipient chosen on Where to submit, or a request to answer. */
export interface RecordRequest {
  recipientId?: string;
  followsId?: string;
}

interface Props {
  projectId: string;
  novelTitle: string;
  offline: boolean;
  recipients: Recipient[];
  /** A form to open on arrival (from a Where to submit row); cleared once opened. */
  record: RecordRequest | null;
  onRecordOpened: () => void;
  /** Opens the Where to submit tab. */
  onAddRecipient: () => void;
  onOpenMilestone: (milestoneId: string) => void;
  /** Told the overdue count whenever the list changes, for the Submissions button. */
  onOverdue?: (count: number) => void;
}

/** The **Submissions** tab: what's overdue, what to send, and every submission with its replies. */
export function SubmissionsTab({ projectId, novelTitle, offline, recipients, record, onRecordOpened, onAddRecipient, onOpenMilestone, onOverdue }: Props) {
  const [list, setListState] = useState<Submission[] | null>(null);
  const [cached, setCached] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<RecordRequest | null>(null);
  const [replyTo, setReplyTo] = useState<Submission | null>(null);
  const [offerFrom, setOfferFrom] = useState<Submission | null>(null);
  const [copy, setCopy] = useState<{ letterId: string; snapshotId: string; name: string } | null>(null);
  const today = localDay();
  const locked = offline || cached;

  const setList = (next: Submission[]) => {
    setListState(next);
    onOverdue?.(overdue(next, today).length);
    void cache.setSubmissions(projectId, next).catch(() => {});
  };
  const replace = (s: Submission) => setList((list ?? []).map((x) => (x.id === s.id ? s : x)));

  const load = () =>
    api.submissions(projectId).then(
      (l) => {
        setCached(false);
        setList(l);
      },
      async (err) => {
        const l = await cache.submissions(projectId).catch(() => null);
        if (l) {
          setCached(true);
          setListState(l);
        } else setError(describeError(err));
      },
    );
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, offline]);

  useEffect(() => {
    if (!record) return;
    setForm(record);
    onRecordOpened();
  }, [record, onRecordOpened]);

  const run = async (action: () => Promise<void>) => {
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(describeError(err));
    }
  };

  if (!list) {
    return error ? (
      <div className="screen-message" role="alert">
        <p>The submissions didn't load.</p>
        <p className="screen-message-detail">{error}</p>
      </div>
    ) : (
      <div className="screen-message">Opening submissions…</div>
    );
  }

  const byRecipient = new Map(recipients.map((r) => [r.id, r]));

  return (
    <div className="submission-tab">
      <div className="submissions-bar">
        {!locked && recipients.length === 0 ? (
          <button className="btn btn-lamp" onClick={onAddRecipient}>
            Add someone to submit to
          </button>
        ) : (
          <button className="btn btn-lamp" disabled={locked} onClick={() => setForm({})}>
            Record a submission
          </button>
        )}
        {locked && <span className="submissions-note">{OFFLINE_SUBMISSIONS}</span>}
      </div>
      {error && (
        <p className="submissions-note bible-error" role="alert">
          {error}
        </p>
      )}
      <SubmissionBoard
        list={list}
        today={today}
        locked={locked}
        recipients={byRecipient}
        onReply={setReplyTo}
        onNudge={(s) => void run(async () => replace(await api.addReply(s.id, { kind: "nudge", on_day: today })))}
        onChangeDate={(s, due) => void run(async () => replace(await api.updateSubmission(s.id, { reply_due: due })))}
        onRecordSending={(s) => setForm({ recipientId: s.recipient_id, followsId: s.id })}
        onDeleteReply={(id) => void run(async () => replace(await api.deleteReply(id)))}
        onDelete={(s) => {
          if (!confirm(`Delete the record of sending to ${s.recipient_name} on ${shortDay(s.sent_on)}? Its replies go with it.`)) return;
          void run(async () => {
            await api.deleteSubmission(s.id);
            await load();
          });
        }}
        onOpenMilestone={onOpenMilestone}
        onOpenCopy={setCopy}
        onExportSample={(s) => void run(() => exportSample(projectId, novelTitle, s.milestone_id, s.sample, null))}
      />
      {form && (
        <RecordForm
          projectId={projectId}
          novelTitle={novelTitle}
          recipients={recipients}
          request={form}
          onClose={() => setForm(null)}
          onRecorded={async () => {
            setForm(null);
            await load();
          }}
        />
      )}
      {replyTo && (
        <ReplyForm
          submission={replyTo}
          onClose={() => setReplyTo(null)}
          onSave={async (reply) => {
            const saved = await api.addReply(replyTo.id, reply);
            replace(saved);
            setReplyTo(null);
            if (reply.kind === "offer" && openOthers(list, saved.id).length) setOfferFrom(saved);
          }}
        />
      )}
      {offerFrom && (
        <OfferChecklist
          others={openOthers(list, offerFrom.id)}
          onTold={(s) => run(async () => replace(await api.addReply(s.id, { kind: "nudge", on_day: today, note: "Told about the offer" })))}
          onClose={() => setOfferFrom(null)}
        />
      )}
      {copy && <LetterCopy {...copy} onClose={() => setCopy(null)} />}
    </div>
  );
}

interface BoardProps {
  list: Submission[];
  today: string;
  locked: boolean;
  recipients: Map<string, Recipient>;
  onReply: (s: Submission) => void;
  onNudge: (s: Submission) => void;
  onChangeDate: (s: Submission, due: string | null) => void;
  onRecordSending: (s: Submission) => void;
  onDeleteReply: (id: string) => void;
  onDelete: (s: Submission) => void;
  onOpenMilestone: (milestoneId: string) => void;
  onOpenCopy: (copy: { letterId: string; snapshotId: string; name: string }) => void;
  onExportSample: (s: Submission) => void;
}

/** Overdue and To send at the top, then every submission with its totals. Pure, for tests. */
export function SubmissionBoard(props: BoardProps) {
  const { list, today, locked, recipients } = props;
  const [grouped, setGrouped] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [dating, setDating] = useState<string | null>(null);
  const late = overdue(list, today);
  const asked = toSend(list);

  if (list.length === 0) {
    return (
      <p className="submissions-empty">
        Nothing sent yet. <strong>Record a submission</strong> each time the novel goes out, and Lantern keeps what went and every reply.
      </p>
    );
  }

  // Follow-ups sit under the submission they answer.
  const top = list.filter((s) => !s.follows_id || !list.some((x) => x.id === s.follows_id));
  const followUps = (s: Submission) => list.filter((x) => x.follows_id === s.id);
  const groups = grouped
    ? [...new Set(top.map((s) => s.recipient_id))].map((id) => ({ key: id, title: top.find((s) => s.recipient_id === id)!.recipient_name, items: top.filter((s) => s.recipient_id === id) }))
    : [{ key: "all", title: "", items: top }];

  const row = (s: Submission, depth = 0) => (
    <li key={s.id} className={`submission${depth ? " is-follow-up" : ""}`}>
      <button className="submission-row" aria-expanded={selected === s.id} onClick={() => setSelected(selected === s.id ? null : s.id)}>
        <span className="submission-date">{shortDay(s.sent_on)}</span>
        <span className="submission-who">{s.recipient_name}</span>
        <span className="submission-status">{STATUS_WORDS[s.status]}</span>
        {whatWent(s) && <span className="submission-what">{whatWent(s)}</span>}
        {latestNote(s) && <span className="submission-note">{latestNote(s)}</span>}
      </button>
      {selected === s.id && <SubmissionDetail submission={s} {...props} />}
      {followUps(s).length > 0 && <ul className="submissions-list">{followUps(s).map((f) => row(f, depth + 1))}</ul>}
    </li>
  );

  return (
    <>
      {late.length > 0 && (
        <section className="book-panel" aria-labelledby="sub-overdue">
          <h3 id="sub-overdue">Overdue</h3>
          <ul className="submission-alerts">
            {late.map((s) => (
              <li key={s.id}>
                <span>{overdueLine(s, recipients.get(s.recipient_id)?.no_reply_means_no ?? false)}</span>
                <span className="submission-actions">
                  <button className="btn btn-quiet" disabled={locked} onClick={() => props.onReply(s)}>Record a reply</button>
                  <button className="btn btn-quiet" disabled={locked} onClick={() => props.onNudge(s)}>Nudged</button>
                  {dating === s.id ? (
                    <input
                      type="date"
                      aria-label="Reply due"
                      autoFocus
                      defaultValue={s.reply_due ?? ""}
                      onBlur={(e) => {
                        setDating(null);
                        if (e.currentTarget.value && e.currentTarget.value !== s.reply_due) props.onChangeDate(s, e.currentTarget.value);
                      }}
                      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                    />
                  ) : (
                    <button className="btn btn-quiet" disabled={locked} onClick={() => setDating(s.id)}>Change date</button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {asked.length > 0 && (
        <section className="book-panel" aria-labelledby="sub-to-send">
          <h3 id="sub-to-send">To send</h3>
          <ul className="submission-alerts">
            {asked.map((s) => (
              <li key={s.id}>
                <span>{toSendLine(s)}</span>
                <span className="submission-actions">
                  <button className="btn btn-quiet" disabled={locked} onClick={() => props.onRecordSending(s)}>Record sending</button>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <div className="submissions-bar">
        <p className="submissions-note">{totalsLine(list)}</p>
        <span className="desk-spacer" />
        <label className="recipient-check">
          <input type="checkbox" checked={grouped} onChange={(e) => setGrouped(e.target.checked)} /> By recipient
        </label>
      </div>
      {groups.map((g) => (
        <section key={g.key} aria-label={g.title || "All submissions"}>
          {g.title && <h3 className="book-act-head">{g.title}</h3>}
          <ul className="submissions-list">{g.items.map((s) => row(s))}</ul>
        </section>
      ))}
    </>
  );
}

function SubmissionDetail({ submission: s, locked, onReply, onDeleteReply, onDelete, onOpenMilestone, onOpenCopy, onExportSample }: BoardProps & { submission: Submission }) {
  return (
    <div className="submission-detail">
      <ol className="submission-replies">
        <li>
          {shortDay(s.sent_on)} · Sent{s.reply_due ? ` · reply due ${shortDay(s.reply_due)}` : ""}
          {s.note && ` · ${s.note}`}
        </li>
        {s.replies.map((r) => (
          <li key={r.id}>
            {shortDay(r.on_day)} · {REPLY_WORDS[r.kind]}
            {r.note && ` · ${r.note}`}{" "}
            <button className="btn btn-quiet" disabled={locked} aria-label={`Remove the reply of ${shortDay(r.on_day)}`} onClick={() => onDeleteReply(r.id)}>
              Remove
            </button>
          </li>
        ))}
      </ol>
      <div className="submission-actions">
        <button className="btn btn-quiet" disabled={locked} onClick={() => onReply(s)}>Record a reply</button>
        {s.milestone_id && s.sample && (
          <button className="btn btn-quiet" onClick={() => onExportSample(s)} disabled={s.milestone_deleted}>Export the sample</button>
        )}
        <button className="btn btn-quiet" disabled={locked} onClick={() => onDelete(s)}>Delete…</button>
      </div>
      <h4 className="book-act-head">What was sent</h4>
      <ul className="submission-sent">
        {s.milestone_id ? (
          <li>
            {s.milestone_deleted ? (
              `${s.milestone_name} (milestone deleted)`
            ) : (
              <button className="btn btn-quiet" onClick={() => onOpenMilestone(s.milestone_id!)}>{s.milestone_name}</button>
            )}
            {s.sample && ` · ${s.sample}`}
          </li>
        ) : (
          s.sample && <li>{s.sample}</li>
        )}
        {s.sent_letters.map((l) => (
          <li key={l.snapshot_id}>
            <button className="btn btn-quiet" onClick={() => onOpenCopy({ letterId: l.letter_id, snapshotId: l.snapshot_id, name: l.name })}>
              {l.name}, as sent
            </button>
          </li>
        ))}
        {!s.milestone_id && !s.sample && s.sent_letters.length === 0 && <li>Nothing recorded.</li>}
      </ul>
    </div>
  );
}

/** Whether each letter goes by default: the first letter of each kind the recipient wants. */
export function defaultLetters(letters: Letter[], recipient: Recipient | undefined): string[] {
  if (!recipient) return [];
  const first = (kind: Letter["kind"]) => letters.find((l) => l.kind === kind)?.id;
  return [recipient.wants_query && first("query"), recipient.wants_synopsis && first("synopsis")].filter((x): x is string => Boolean(x));
}

interface FormProps {
  projectId: string;
  novelTitle: string;
  recipients: Recipient[];
  request: RecordRequest;
  onClose: () => void;
  onRecorded: () => Promise<void>;
}

function RecordForm({ projectId, novelTitle, recipients, request, onClose, onRecorded }: FormProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const [recipientId, setRecipientId] = useState(request.recipientId ?? recipients.find((r) => !r.closed)?.id ?? recipients[0]?.id ?? "");
  const recipient = recipients.find((r) => r.id === recipientId);
  const [sentOn, setSentOn] = useState(localDay());
  const [milestones, setMilestones] = useState<Milestone[] | null>(null);
  const [milestoneId, setMilestoneId] = useState<string>("");
  const [letters, setLetters] = useState<Letter[]>([]);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [sample, setSample] = useState("");
  const [due, setDue] = useState<string>("");
  const [noReminder, setNoReminder] = useState(false);
  const [exclusive, setExclusive] = useState(false);
  const [note, setNote] = useState("");
  const [warnings, setWarnings] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    api.milestones(projectId).then((m) => {
      setMilestones(m);
      setMilestoneId(m[0]?.id ?? "");
    }, () => setMilestones([]));
    api.letters(projectId).then(setLetters, () => {});
  }, [projectId]);

  // Prefill from the recipient each time it changes.
  useEffect(() => {
    if (!recipient) return;
    setSample(request.followsId ? "Full manuscript" : describeSample(recipient.sample_unit, recipient.sample_amount));
    setExclusive(recipient.exclusive);
    setNoReminder(!recipient.response_days);
    setChosen(new Set(request.followsId ? [] : defaultLetters(letters, recipient)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recipientId, letters]);
  useEffect(() => {
    if (recipient?.response_days) setDue(addDays(sentOn, recipient.response_days));
  }, [recipient, sentOn]);

  const input = (): SubmissionInput => ({
    recipient_id: recipientId,
    sent_on: sentOn,
    reply_due: noReminder || !due ? null : due,
    exclusive,
    milestone_id: milestoneId || null,
    sample: sample.trim(),
    letter_ids: [...chosen],
    follows_id: request.followsId ?? null,
    note: note.trim(),
  });

  // Warnings are asked for first and shown above Record; they never stop it.
  useEffect(() => {
    if (!recipientId) return;
    const t = window.setTimeout(() => {
      api.checkSubmission(projectId, input()).then((r) => setWarnings(r.warnings), () => setWarnings([]));
    }, 300);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recipientId, sentOn, exclusive]);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      // Any letter written on this device but not yet saved goes first, so the record keeps it.
      for (const id of chosen) {
        const draft = readDraft(id);
        if (!draft) continue;
        try {
          await api.saveLetter(id, draft.content, draft.base_version);
          clearDraft(id);
        } catch (err) {
          throw new Error(`Couldn't save the latest ${letters.find((l) => l.id === id)?.name ?? "letter"}, so nothing was recorded. ${describeError(err)}`);
        }
      }
      await api.createSubmission(projectId, input());
      await onRecorded();
    } catch (err) {
      setError(err instanceof Error && !(err as { status?: number }).status ? err.message : describeError(err));
    } finally {
      setBusy(false);
    }
  };

  const unit = recipient?.sample_unit ?? "";
  const amount = recipient?.sample_amount ?? null;
  const milestone = milestones?.find((m) => m.id === milestoneId) ?? null;

  return (
    <dialog ref={ref} className="share-dialog recipient-form" onClose={onClose} aria-labelledby="record-title">
      <form
        method="dialog"
        className="share-dialog-body"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <h2 id="record-title">{request.followsId ? "Record sending what was asked" : "Record a submission"}</h2>
        <div className="recipient-fields">
          <label>
            Sent to
            <select value={recipientId} disabled={Boolean(request.followsId)} onChange={(e) => setRecipientId(e.target.value)}>
              {recipients.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                  {r.closed ? " (closed)" : ""}
                </option>
              ))}
            </select>
          </label>
          <label>
            Date sent
            <input type="date" required value={sentOn} onChange={(e) => setSentOn(e.target.value)} />
          </label>
          <label>
            Milestone
            <select value={milestoneId} onChange={(e) => setMilestoneId(e.target.value)}>
              {milestones?.length === 0 && <option value="">No milestones yet</option>}
              {milestones?.map((m) => (
                <option key={m.id} value={m.id}>{m.name}</option>
              ))}
              {milestones && milestones.length > 0 && <option value="">No milestone</option>}
            </select>
          </label>
          {letters.length > 0 && (
            <fieldset className="recipient-wants-fields">
              <legend>Letters sent</legend>
              {letters.map((l) => (
                <label key={l.id} className="recipient-check">
                  <input
                    type="checkbox"
                    checked={chosen.has(l.id)}
                    onChange={(e) =>
                      setChosen((c) => {
                        const next = new Set(c);
                        if (e.target.checked) next.add(l.id);
                        else next.delete(l.id);
                        return next;
                      })
                    }
                  />{" "}
                  {l.name}
                </label>
              ))}
            </fieldset>
          )}
          <label>
            Sample
            <input maxLength={200} value={sample} placeholder="First 3 chapters, Full manuscript…" onChange={(e) => setSample(e.target.value)} />
          </label>
          {milestone && (
            <div className="submission-actions">
              <button
                type="button"
                className="btn btn-quiet"
                onClick={() => void exportSample(projectId, novelTitle, milestone.id, sample || "Full manuscript", request.followsId ? { unit: "", amount: null } : { unit, amount }, setPreview).catch((err) => setError(describeError(err)))}
              >
                Export the sample
              </button>
              {preview && <span className="submissions-note">{preview}</span>}
            </div>
          )}
          <div className="recipient-sample">
            <label>
              Reply due
              <input type="date" value={due} disabled={noReminder} onChange={(e) => setDue(e.target.value)} />
            </label>
            <label className="recipient-check">
              <input type="checkbox" checked={noReminder} onChange={(e) => setNoReminder(e.target.checked)} /> No reminder
            </label>
          </div>
          <label className="recipient-check">
            <input type="checkbox" checked={exclusive} onChange={(e) => setExclusive(e.target.checked)} /> Exclusive
          </label>
          <label>
            Note
            <textarea maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Through their form, personalised…" />
          </label>
        </div>
        {warnings.length > 0 && (
          <ul className="submission-warnings" role="status">
            {warnings.map((w) => <li key={w}>{w}</li>)}
          </ul>
        )}
        {error && <p className="export-error" role="alert">{error}</p>}
        <div className="export-actions">
          <span className="desk-spacer" />
          <button type="button" className="btn btn-quiet" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-lamp" disabled={busy || !recipientId || !sentOn}>Record</button>
        </div>
      </form>
    </dialog>
  );
}

/**
 * Build and save the sample from a milestone's chapters. With `cut`, the sample follows the
 * recipient's unit and amount; without, it is read from the sample's words ("First 3 chapters").
 */
async function exportSample(
  projectId: string,
  novelTitle: string,
  milestoneId: string | null,
  sampleName: string,
  cut: { unit: Recipient["sample_unit"]; amount: number | null } | null,
  onPreview?: (text: string) => void,
) {
  if (!milestoneId) throw new Error("Choose a milestone to export the sample from.");
  const milestone = (await api.milestones(projectId)).find((m) => m.id === milestoneId);
  if (!milestone) throw new Error("That milestone isn't there any more.");
  const { milestoneTexts, exportSampleDocx } = await import("../export");
  const texts = await milestoneTexts(milestone);
  const { unit, amount } = cut ?? parseSample(sampleName);
  const sample: Sample = buildSample(texts, unit, amount);
  onPreview?.(sampleEnds(sample));
  let author = "";
  try {
    author = localStorage.getItem("lantern:author") ?? "";
  } catch {
    /* no saved name */
  }
  exportSampleDocx(projectId, novelTitle, author, sample, sampleName || "Full manuscript");
}

/** Read "First 3 chapters" or "First 10,000 words" back into a unit and amount; anything else is the whole book. */
export function parseSample(text: string): { unit: Recipient["sample_unit"]; amount: number | null } {
  const m = text.trim().match(/^first\s+([\d,]+)?\s*(chapters?|pages?|words?)$/i);
  if (!m) return { unit: "", amount: null };
  const amount = m[1] ? Number(m[1].replace(/,/g, "")) : 1;
  const unit = m[2].toLowerCase().replace(/s?$/, "s") as Recipient["sample_unit"];
  return { unit, amount };
}

function ReplyForm({ submission, onClose, onSave }: { submission: Submission; onClose: () => void; onSave: (r: { kind: ReplyKind; on_day: string; note: string }) => Promise<void> }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [kind, setKind] = useState<ReplyKind>("rejection");
  const [day, setDay] = useState(localDay());
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  return (
    <dialog ref={ref} className="share-dialog" onClose={onClose} aria-labelledby="reply-title">
      <form
        method="dialog"
        className="share-dialog-body"
        onSubmit={(e) => {
          e.preventDefault();
          onSave({ kind, on_day: day, note: note.trim() }).catch((err) => setError(describeError(err)));
        }}
      >
        <h2 id="reply-title">Reply from {submission.recipient_name}</h2>
        <div className="recipient-fields">
          <label>
            Reply
            <select value={kind} onChange={(e) => setKind(e.target.value as ReplyKind)}>
              <option value="request">Asked for more</option>
              <option value="rejection">No</option>
              <option value="offer">Offer</option>
              <option value="no_reply">No reply</option>
              <option value="withdrawn">Withdrawn</option>
            </select>
          </label>
          <label>
            Date
            <input type="date" required value={day} onChange={(e) => setDay(e.target.value)} />
          </label>
          <label>
            Note
            <input maxLength={1000} value={note} placeholder="Asked for the full, a personal note…" onChange={(e) => setNote(e.target.value)} />
          </label>
        </div>
        {error && <p className="export-error" role="alert">{error}</p>}
        <div className="export-actions">
          <span className="desk-spacer" />
          <button type="button" className="btn btn-quiet" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-lamp">Record</button>
        </div>
      </form>
    </dialog>
  );
}

/** After an offer: the novel's other open submissions, to tell and mark one by one. */
export function OfferChecklist({ others, onTold, onClose }: { others: Submission[]; onTold: (s: Submission) => Promise<void>; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [told, setTold] = useState<Set<string>>(new Set());
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  return (
    <dialog ref={ref} className="share-dialog" onClose={onClose} aria-labelledby="offer-title">
      <div className="share-dialog-body">
        <h2 id="offer-title">Tell the others</h2>
        <p>Agents expect to hear about an offer. Tell them, then mark each one.</p>
        <ul className="submission-alerts">
          {others.filter((s) => isOpen(s.status)).map((s) => (
            <li key={s.id}>
              <span>{s.recipient_name} · sent {shortDay(s.sent_on)}</span>
              <button
                className="btn btn-quiet"
                disabled={told.has(s.id)}
                onClick={() => void onTold(s).then(() => setTold((t) => new Set(t).add(s.id)))}
              >
                {told.has(s.id) ? "Told" : "Told them"}
              </button>
            </li>
          ))}
        </ul>
        <div className="export-actions">
          <button className="btn btn-lamp" onClick={onClose}>Done</button>
        </div>
      </div>
    </dialog>
  );
}

/** A letter as it was sent, from its History copy. */
function LetterCopy({ letterId, snapshotId, name, onClose }: { letterId: string; snapshotId: string; name: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [content, setContent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    api.letterSnapshot(letterId, snapshotId).then((s) => setContent(s.content), (err) => setError(describeError(err)));
  }, [letterId, snapshotId]);
  return (
    <dialog ref={ref} className="share-dialog" onClose={onClose} aria-labelledby="copy-title">
      <div className="share-dialog-body">
        <h2 id="copy-title">{name}, as sent</h2>
        {error && <p className="export-error" role="alert">{error}</p>}
        {content === null && !error ? <p>Opening…</p> : <div className="history-text">{content}</div>}
        <div className="export-actions">
          <button className="btn btn-lamp" onClick={onClose}>Close</button>
        </div>
      </div>
    </dialog>
  );
}

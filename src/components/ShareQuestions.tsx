import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { api, ApiError, describeError } from "../api";
import { useLeaveGuard } from "../leaveGuard";
import { byReader, inReadingOrder, NO_NAME, withAnswer, withQuestion } from "../shareQuestions";
import type { ShareAnswer, ShareQuestion } from "../../shared/types";

/** A chapter a link shows. */
export interface QuestionChapter { id: string; title: string }

const MAX_QUESTION_LENGTH = 300;
const NEEDS_CONNECTION = "Questions and answers need a connection. Go online and try again.";
/** The chapter list's value for the end of the book; a chapter id is never empty. */
const END = "";

const day = (stamp: string) => new Date(stamp).toLocaleDateString();
const cardOf = (question: ShareQuestion, answer: ShareAnswer) => `${question.id} ${answer.answer_key}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const placeOf = (question: ShareQuestion) => question.chapter_id === null ? "The end of the book" : `After “${question.chapter_title ?? "a deleted chapter"}”`;

interface Props {
  link: { id: string; label: string; milestone_id?: string | null };
  /** The novel's own chapters. A milestone link's are fetched. */
  chapters?: QuestionChapter[];
  /** Links with questions that could be copied here. */
  others?: { id: string; label: string; question_count: number }[];
  /** A revoked link: its questions and answers are only for reading. */
  revoked?: boolean;
  onCount?: (linkId: string, count: number) => void;
}

/** A link's questions for its readers and what they answered. Names and answers are strangers' text, always shown as plain text. */
export function ShareQuestions({ link, chapters: novelChapters = [], others = [], revoked = false, onCount }: Props) {
  const id = useId();
  const [questions, setQuestions] = useState<ShareQuestion[] | null>(null);
  const [copyOf, setCopyOf] = useState<QuestionChapter[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [readers, setReaders] = useState(false);
  const [adding, setAdding] = useState({ body: "", chapterId: END });
  const [editing, setEditing] = useState<{ id: string; body: string; chapterId: string } | null>(null);
  const [copyFrom, setCopyFrom] = useState("");
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  /** What went wrong or was done, beside what it was about: a question's id, an answer's card, "add" or "copy". */
  const [notice, setNotice] = useState<{ at: string; text: string; error: boolean } | null>(null);
  const section = useRef<HTMLDivElement>(null);
  // The control to focus once a change is on screen, first match that can take it.
  const refocus = useRef<string[]>([]);

  const milestoneId = link.milestone_id ?? null;
  const chapters = milestoneId ? copyOf ?? [] : novelChapters;
  const chapterIds = chapters.map((chapter) => chapter.id);

  useEffect(() => {
    let live = true;
    setLoadError("");
    void Promise.all([
      api.shareQuestions(link.id),
      milestoneId ? api.milestoneChapters(milestoneId) : null,
    ]).then(([loaded, copies]) => {
      if (!live) return;
      setCopyOf(copies && copies.map((chapter) => ({ id: chapter.chapter_id, title: chapter.title })));
      setQuestions(loaded);
      onCount?.(link.id, loaded.length);
    }).catch((e) => { if (live) setLoadError(e instanceof ApiError ? describeError(e) : NEEDS_CONNECTION); });
    return () => { live = false; };
  }, [link.id, milestoneId, attempt, onCount]);

  useLayoutEffect(() => {
    if (busy || !refocus.current.length) return;
    const names = refocus.current;
    refocus.current = [];
    for (const name of names) {
      const control = section.current?.querySelector<HTMLElement>(`[data-control="${name}"]:not(:disabled)`);
      if (control) return control.focus();
    }
  });

  const edited = editing && questions?.find((question) => question.id === editing.id);
  const editLost = edited && (editing.body !== edited.body || editing.chapterId !== (edited.chapter_id ?? END))
    ? `Leave without saving? Your changes to the question “${edited.body}” will be lost.` : null;
  useLeaveGuard(editLost);
  useLeaveGuard(adding.body.trim() ? "Leave without adding your question? What you wrote will be lost." : null);

  const store = useCallback((next: ShareQuestion[]) => {
    setQuestions(next);
    onCount?.(link.id, next.length);
  }, [link.id, onCount]);

  /** One change at a time. What goes wrong is said beside what it was for, and nothing typed is lost. */
  const change = async (at: string, action: () => Promise<string | void>, focus: string[] = []) => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setNotice(null);
    try {
      if (!navigator.onLine) throw new TypeError(NEEDS_CONNECTION);
      const done = await action();
      if (done) setNotice({ at, text: done, error: false });
      refocus.current = focus;
    } catch (e) {
      setNotice({ at, text: e instanceof ApiError ? describeError(e) : NEEDS_CONNECTION, error: true });
    } finally {
      working.current = false;
      setBusy(false);
    }
  };
  const list = questions ?? [];

  const add = (event: FormEvent) => {
    event.preventDefault();
    const body = adding.body.trim();
    if (!body) return;
    void change("add", async () => {
      const created = await api.createShareQuestion(link.id, { chapterId: adding.chapterId || null, body });
      store(withQuestion(list, created, chapterIds));
      setAdding({ ...adding, body: "" });
      return "Added.";
    }, ["add"]);
  };

  const copy = (event: FormEvent) => {
    event.preventDefault();
    if (!copyFrom) return;
    void change("copy", async () => {
      const next = await api.copyShareQuestions(link.id, copyFrom);
      const known = new Set(list.map((question) => question.id));
      const added = next.filter((question) => !known.has(question.id)).length;
      store(next);
      return added ? `Copied ${plural(added, "question")}.` : "This link already asks all of those.";
    });
  };

  const beginEdit = (question: ShareQuestion) => {
    if (editLost && !confirm(editLost)) return;
    setNotice(null);
    setEditing({ id: question.id, body: question.body, chapterId: question.chapter_id ?? END });
    refocus.current = [`${question.id}:words`, `${question.id}:place`];
  };
  const endEdit = () => {
    if (busy || !editing || (editLost && !confirm(editLost))) return;
    setEditing(null);
    setNotice(null);
    refocus.current = [`${editing.id}:edit`];
  };
  const save = (event: FormEvent, question: ShareQuestion) => {
    event.preventDefault();
    if (!editing) return;
    const body = editing.body.trim();
    const chapterId = editing.chapterId || null;
    const patch = { ...(body !== question.body && { body }), ...(chapterId !== question.chapter_id && { chapterId }) };
    void change(question.id, async () => {
      if (Object.keys(patch).length) {
        try {
          store(withQuestion(list, await api.updateShareQuestion(question.id, patch), chapterIds));
        } catch (e) {
          // Answered since the list was read: show the answers, and keep the new words in the box.
          if (e instanceof ApiError && e.data?.code === "answered") store(await api.shareQuestions(link.id));
          throw e;
        }
      }
      setEditing(null);
    }, [`${question.id}:edit`]);
  };

  const remove = (question: ShareQuestion) => void change(question.id, async () => {
    // Read again first, so answers that came since the list was opened aren't deleted unseen.
    const fresh = await api.shareQuestions(link.id);
    store(fresh);
    const answered = fresh.find((other) => other.id === question.id)?.answers.length ?? 0;
    if (answered && !confirm(`Remove this question and its ${plural(answered, "answer")}? This can’t be undone.`)) {
      refocus.current = [`${question.id}:remove`];
      return;
    }
    if (fresh.some((other) => other.id === question.id)) await api.deleteShareQuestion(question.id);
    store(fresh.filter((other) => other.id !== question.id));
    setEditing((current) => current?.id === question.id ? null : current);
    const at = list.findIndex((other) => other.id === question.id);
    const near = list[at + 1] ?? list[at - 1];
    refocus.current = [...near ? [`${near.id}:edit`] : [], "add"];
  });

  /** A reader can change an answer while it's on screen. Then nothing is done to it, and the new words are shown. */
  const toAnswer = async (action: () => Promise<unknown>) => {
    try {
      await action();
    } catch (e) {
      if (e instanceof ApiError && e.data?.code === "changed") store(await api.shareQuestions(link.id));
      throw e;
    }
  };
  const markDone = (question: ShareQuestion, answer: ShareAnswer) => void change(cardOf(question, answer), async () => {
    const resolved = !answer.resolved_at;
    await toAnswer(() => api.resolveShareAnswer(question.id, answer.answer_key, answer.body, resolved));
    store(withAnswer(list, question.id, answer.answer_key, (row) => ({ ...row, resolved_at: resolved ? new Date().toISOString() : null })));
  });
  const removeAnswer = (question: ShareQuestion, answer: ShareAnswer) => {
    if (!confirm(`Delete this answer from ${answer.display_name || "a reader with no name"}? This can’t be undone.`)) return;
    void change(cardOf(question, answer), async () => {
      await toAnswer(() => api.deleteShareAnswer(question.id, answer.answer_key, answer.body));
      store(withAnswer(list, question.id, answer.answer_key, () => null));
    }, [`${question.id}:edit`, "readers", "add"]);
  };

  const say = (at: string) => notice?.at === at &&
    <p className={notice.error ? "share-error" : "share-note"} role={notice.error ? "alert" : "status"}>{notice.text}</p>;

  const answerCard = (question: ShareQuestion, answer: ShareAnswer, heading: ReactNode) => (
    <li key={cardOf(question, answer)} className={`share-answer${answer.resolved_at ? " is-done" : ""}`}>
      {heading}
      <p className="share-answer-date">
        {answer.updated_at === answer.created_at ? day(answer.created_at) : `Changed ${day(answer.updated_at)}`}{answer.resolved_at && " · Done"}
      </p>
      <p className="share-answer-text">{answer.body}</p>
      {!revoked && <div className="share-actions">
        <button type="button" className="btn btn-quiet" aria-disabled={busy} onClick={() => markDone(question, answer)}>{answer.resolved_at ? "Reopen" : "Mark done"}</button>
        <button type="button" className="btn btn-quiet" aria-disabled={busy} onClick={() => removeAnswer(question, answer)}>Delete</button>
      </div>}
      {say(cardOf(question, answer))}
    </li>
  );

  const placeChoice = (value: string, onChange: (chapterId: string) => void, control: string, current?: ShareQuestion) => (
    <label className="share-field">Ask after
      <select data-control={control} value={value} onChange={(event) => onChange(event.target.value)}>
        <option value={END}>The end of the book</option>
        {chapters.map((chapter) => <option key={chapter.id} value={chapter.id}>{chapter.title}</option>)}
        {current?.chapter_id && !chapterIds.includes(current.chapter_id) &&
          <option value={current.chapter_id}>{current.chapter_title ?? "A deleted chapter"} (not in this link)</option>}
      </select>
    </label>
  );

  const editForm = (question: ShareQuestion) => editing && (
    <form className="share-question-form" onSubmit={(event) => save(event, question)} onKeyDown={(event) => {
      if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
      event.preventDefault(); // only the form closes, not the dialog
      endEdit();
    }}>
      {(!question.answers.length || editing.body !== question.body) && <label className="share-field">Question
        <textarea data-control={`${question.id}:words`} rows={2} maxLength={MAX_QUESTION_LENGTH} required value={editing.body}
          onChange={(event) => setEditing({ ...editing, body: event.target.value })} /></label>}
      {question.answers.length > 0 && <>
        {editing.body === question.body && <p className="share-question-words">{question.body}</p>}
        <p className="share-note">Answered, so its words can’t change</p>
      </>}
      {placeChoice(editing.chapterId, (chapterId) => setEditing({ ...editing, chapterId }), `${question.id}:place`, question)}
      <div className="share-actions">
        <button className="btn" aria-disabled={busy} disabled={!editing.body.trim()}>Save</button>
        <button type="button" className="btn btn-quiet" aria-disabled={busy} onClick={endEdit}>Cancel</button>
      </div>
    </form>
  );

  const notAsked = (question: ShareQuestion) => !question.asked && <p className="share-question-unasked">
    {revoked ? "The link doesn’t show this chapter." : "Not asked: this link doesn’t show this chapter. Move the question to one it does."}
  </p>;

  const answered = list.some((question) => question.answers.length > 0);
  return (
    <div className="share-questions" ref={section} role="group" aria-label={`Questions for ${link.label || "Review link"}`}>
      {questions === null && (loadError
        ? <><p className="share-error" role="alert">{loadError}</p><button type="button" className="btn" onClick={() => setAttempt((n) => n + 1)}>Try again</button></>
        : <p className="share-note">Loading questions…</p>)}
      {questions !== null && <>
        {answered && <div className="share-actions">
          <button type="button" className="btn btn-quiet" data-control="readers" aria-pressed={readers} onClick={() => {
            if (editLost && !confirm(editLost)) return;
            setEditing(null);
            setReaders(!readers);
          }}>By reader</button>
        </div>}
        {!list.length && <p className="share-note">No questions yet. Readers see each one below the chapter it’s asked after.</p>}
        {readers && answered ? <ul className="share-readers">
          {byReader(list).map((reader) => <li key={reader.key}>
            <h4>{reader.name}</h4>
            <ul className="share-answers is-reader">
              {reader.answers.map(({ question, answer }) => answerCard(question, answer, <>
                <p className="share-question-place">{placeOf(question)}</p>
                <p className="share-question-words">{question.body}</p>
              </>))}
            </ul>
          </li>)}
        </ul> : <ol className="share-question-list">
          {inReadingOrder(list, chapterIds).map((question) => <li key={question.id}>
            <p className="share-question-place">{placeOf(question)}</p>
            {editing?.id === question.id ? editForm(question) : <p className="share-question-words">{question.body}</p>}
            {notAsked(question)}
            {!revoked && editing?.id !== question.id && <div className="share-actions">
              <button type="button" className="btn btn-quiet" data-control={`${question.id}:edit`} aria-describedby={`${id}-${question.id}`}
                onClick={() => beginEdit(question)}>{question.answers.length ? "Move" : "Edit"}</button>
              <button type="button" className="btn btn-quiet" data-control={`${question.id}:remove`} aria-disabled={busy} aria-describedby={`${id}-${question.id}`}
                onClick={() => remove(question)}>Remove</button>
              {question.answers.length > 0 && <span className="share-question-fixed">Answered, so its words can’t change</span>}
            </div>}
            {say(question.id)}
            <span hidden id={`${id}-${question.id}`}>{question.body}</span>
            {question.answers.length === 0 ? <p className="share-note">No answers yet</p> : <ul className="share-answers" aria-label="Answers">
              {question.answers.map((answer) => answerCard(question, answer, <strong>{answer.display_name || NO_NAME}</strong>))}
            </ul>}
          </li>)}
        </ol>}
        {!revoked && <>
          <form className="share-question-form" onSubmit={add}>
            <label className="share-field">New question
              <textarea data-control="add" rows={2} maxLength={MAX_QUESTION_LENGTH} value={adding.body} placeholder="e.g. Where did you guess the ending?"
                onChange={(event) => setAdding({ ...adding, body: event.target.value })} /></label>
            <div className="share-question-add">
              {placeChoice(adding.chapterId, (chapterId) => setAdding({ ...adding, chapterId }), "add-place")}
              <button className="btn" aria-disabled={busy} disabled={!adding.body.trim()}>Add question</button>
            </div>
            {say("add")}
          </form>
          {others.length > 0 && <form onSubmit={copy}>
            <div className="share-question-add">
              <label className="share-field">Copy questions from…
                <select value={copyFrom} onChange={(event) => setCopyFrom(event.target.value)}>
                  <option value="">Choose a link</option>
                  {others.map((other) => <option key={other.id} value={other.id}>{other.label || "Review link"} ({other.question_count})</option>)}
                </select>
              </label>
              <button className="btn" aria-disabled={busy} disabled={!copyFrom}>Copy questions</button>
            </div>
            {say("copy")}
          </form>}
        </>}
      </>}
    </div>
  );
}

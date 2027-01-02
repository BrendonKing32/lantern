import { useEffect, useId, useReducer, useRef, useState, type FormEvent } from "react";
import { api, ApiError } from "../api";
import { MAX_ANSWER_LENGTH, type ReaderAnswers } from "../readerAnswers";
import type { SharedQuestion } from "../../shared/types";

const SENT = "Sent to the author. You can change it here.";
const SENT_NOT_KEPT = "Sent to the author. You can change it until you close this page: this browser can't keep a copy.";
const count = (n: number) => n.toLocaleString("en-US");

/** What a failed send says. The answer is always still in its box. */
function answerError(e: unknown): string {
  if (!(e instanceof ApiError)) return "Couldn't reach Lantern, so this isn't sent. Your answer is still here. Check your connection and send it again.";
  if (e.status === 404 && e.data?.code === "not_asked") return "The author no longer asks this question, so your answer can't be sent. What you wrote is still here.";
  if (e.status === 404) return "This review link has been revoked, so your answer can't be sent. What you wrote is still here if you want to copy it.";
  if (e.status === 429) return "This review link has had a lot of comments and answers in the last hour. Your answer is still here. Send it again later.";
  return `${e.message} Your answer is still here.`;
}

interface Props {
  token: string;
  chapterId: string;
  /** Those asked after the open chapter. Nothing here may hint that there are others. */
  questions: SharedQuestion[];
  answers: ReaderAnswers;
  displayName: string;
  onDisplayName: (name: string) => void;
  /** Fetch a question's words again and show them. Null when the chapter no longer asks it. */
  onReread: (chapterId: string, questionId: string) => Promise<SharedQuestion | null>;
}

/**
 * "The author asks", below a chapter's text. It stays on the page while the reader changes chapter, so
 * an answer on its way then is still marked as sent.
 */
export function ReaderQuestions({ token, chapterId, questions, answers, displayName, onDisplayName, onReread }: Props) {
  const id = useId();
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const [sending, setSending] = useState<Record<string, boolean>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const working = useRef(new Set<string>());

  // Another tab, or a newer copy of this page before the reader came back to this one, may have kept
  // more. What each box shows is read from there, so an older copy never puts its own text back.
  useEffect(() => {
    const reread = () => {
      if (answers.name()) onDisplayName(answers.name());
      redraw();
    };
    const stored = (event: StorageEvent) => { if (answers.owns(event.key)) reread(); };
    const shown = (event: PageTransitionEvent) => { if (event.persisted) reread(); };
    window.addEventListener("storage", stored);
    window.addEventListener("pageshow", shown);
    return () => {
      window.removeEventListener("storage", stored);
      window.removeEventListener("pageshow", shown);
    };
  }, [answers, onDisplayName]);

  const say = (questionId: string, error: string) => setErrors((current) => ({ ...current, [questionId]: error }));

  const send = async (event: FormEvent, question: SharedQuestion) => {
    event.preventDefault();
    const text = answers.text(question.id);
    const body = text.trim();
    if (!body || working.current.has(question.id)) return;
    if (body.length > MAX_ANSWER_LENGTH) {
      return say(question.id, `This is ${count(body.length)} characters, so it isn't sent. Shorten it to ${count(MAX_ANSWER_LENGTH)} or fewer and send it again.`);
    }
    working.current.add(question.id);
    setSending((current) => ({ ...current, [question.id]: true }));
    say(question.id, "");
    const name = displayName.trim();
    try {
      await api.putReaderAnswer(token, question.id, { key: answers.key(), question: question.body, displayName: name, body });
      answers.sent(question.id, question.body, text);
      answers.keepName(name);
    } catch (e) {
      say(question.id, e instanceof ApiError && e.data?.code === "reworded" ? await reworded(question.id, e) : answerError(e));
    } finally {
      working.current.delete(question.id);
      setSending((current) => ({ ...current, [question.id]: false }));
    }
  };

  const reworded = async (questionId: string, e: ApiError) => {
    try {
      return await onReread(chapterId, questionId)
        ? "The author has changed this question since you opened the chapter. Read the new words, then send your answer again."
        : "The author has changed this question and no longer asks it here, so your answer can't be sent. What you wrote is still here.";
    } catch {
      return answerError(e);
    }
  };

  if (!questions.length) return null;
  return (
    <section className="public-feedback public-questions" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>The author asks</h2>
      <p>
        Answer any you like. Your answers go only to the author, with your name if you give one. The author can tell which
        answers came from the same reader, but they aren’t joined to how far you’ve read. This browser keeps a copy, so you can
        change them.
      </p>
      <form onSubmit={(event) => event.preventDefault()}>
        <label>
          <span>Your name (optional)</span>
          <input value={displayName} maxLength={80} onChange={(event) => {
            onDisplayName(event.target.value);
            answers.keepName(event.target.value);
          }} />
        </label>
      </form>
      {questions.map((question) => {
        const text = answers.text(question.id);
        const length = text.trim().length;
        const sent = answers.isSent(question.id, question.body);
        const status = errors[question.id] || (sent && !sending[question.id] ? (answers.isKept(question.id) ? SENT : SENT_NOT_KEPT) : "");
        return (
          <form key={question.id} className="public-question" onSubmit={(event) => void send(event, question)}>
            <label>
              <span className="public-question-words" id={`${id}-${question.id}`}>{question.body}</span>
              <textarea rows={4} value={text} aria-describedby={`${id}-${question.id}-status`} onChange={(event) => {
                answers.type(question.id, event.target.value);
                if (errors[question.id]) say(question.id, "");
                redraw();
              }} />
            </label>
            {length > MAX_ANSWER_LENGTH * 0.9 && <p className={length > MAX_ANSWER_LENGTH ? "is-over" : undefined}>{count(length)} of {count(MAX_ANSWER_LENGTH)} characters</p>}
            <p className={errors[question.id] ? "public-question-error" : "public-feedback-status"} role="status" id={`${id}-${question.id}-status`}>{status}</p>
            {/* Not disabled while sending, or keyboard focus would be lost. */}
            <button className="btn btn-lamp" disabled={!length} aria-describedby={`${id}-${question.id}`}>
              {sending[question.id] ? "Sending…" : "Send answer"}
            </button>
          </form>
        );
      })}
    </section>
  );
}

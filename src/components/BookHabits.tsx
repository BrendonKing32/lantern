import { useEffect, useMemo, useRef, useState } from "react";
import { mapConcurrent } from "../../shared/concurrency";
import { canIgnore } from "../../shared/proseIgnored";
import { bibleWords } from "../../shared/wikilinks";
import type { ChapterMeta, GuideEntry } from "../../shared/types";
import { excerptOf, findPhrases, PHRASES_SHOWN, quoteOf, type HabitsInput, type Phrase, type PhraseUse } from "../bookHabits";
import { habitsSkipDialogue, saveHabitsSkipDialogue } from "../bookHabitsSettings";
import { countOf } from "../bookStructure";
import { changeProseIgnored, fetchProseIgnored, savedProseIgnored } from "../proseIgnored";
import { readableText } from "../proseLens/readable";
import { chapterText } from "../sync";

const CHAPTER_READ_CONCURRENCY = 6;

interface Props {
  projectId: string;
  /** In reading order. */
  chapters: ChapterMeta[];
  /** The Story Guide entries links can reach. Their names don't make a phrase. */
  entries: GuideEntry[];
  /** Ignoring a phrase, and marking it again, need a connection. */
  offline: boolean;
  onOpenQuote: (chapterId: string, quote: string, occurrence: number) => void;
}

/** The chapters as they were read. Results keep to these, whatever changes later. */
interface Book {
  chapters: { id: string; title: string }[];
  texts: string[];
}

type Look =
  | { is: "idle"; note?: string }
  | { is: "reading"; done: number; total: number }
  | { is: "counting" }
  | { is: "failed"; message: string }
  | { is: "found"; book: Book; phrases: Phrase[] };

/** "“One”, “Two” and 3 other chapters". */
export function namesOf(titles: string[]): string {
  const quoted = titles.map((title) => `“${title}”`);
  if (quoted.length === 1) return quoted[0];
  if (quoted.length <= 3) return `${quoted.slice(0, -1).join(", ")} and ${quoted[quoted.length - 1]}`;
  return `${quoted.slice(0, 2).join(", ")} and ${quoted.length - 2} other chapters`;
}

export const tallyOf = (phrase: Phrase) => `${countOf(phrase.uses.length, "time")} in ${countOf(phrase.chapters, "chapter")}`;

/**
 * Count phrases off the main thread. The worker's file may not be on this device yet when it's
 * offline; then they're counted here, which holds the page up for a moment. Null if neither works.
 * What it returns ends it, and then nothing comes back.
 */
function countPhrases(input: HabitsInput, done: (phrases: Phrase[] | null) => void): () => void {
  let worker: Worker | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const countHere = () => {
    worker?.terminate();
    // Once the page has had a chance to say it's counting.
    timer = setTimeout(() => {
      let phrases: Phrase[] | null = null;
      try {
        phrases = findPhrases(input);
      } catch {
        // Said by the caller.
      }
      done(phrases);
    }, 50);
  };
  try {
    worker = new Worker(new URL("../bookHabits.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }: MessageEvent<Phrase[]>) => {
      worker?.terminate();
      done(data);
    };
    worker.onerror = worker.onmessageerror = countHere;
    worker.postMessage(input);
  } catch {
    countHere();
  }
  return () => {
    worker?.terminate();
    clearTimeout(timer);
  };
}

/** Habits, in Analytics → Book: what repeats across the whole book. It runs on this device and changes nothing. */
export function BookHabits({ projectId, chapters, entries, offline, onOpenQuote }: Props) {
  const [look, setLook] = useState<Look>({ is: "idle" });
  const [skipDialogue, setSkipDialogue] = useState(habitsSkipDialogue);
  const [open, setOpen] = useState<string | null>(null);
  const [ignored, setIgnored] = useState(() => savedProseIgnored(projectId).phrases);
  const [error, setError] = useState("");
  /** Ends the look that is running. */
  const stopLook = useRef(() => {});
  /** The book being counted, so Skip dialogue can count it again without reading it again. */
  const book = useRef<Book | null>(null);
  const section = useRef<HTMLElement>(null);
  const changing = useRef(false);
  /** Where focus goes once a button that had it is gone: the first of these there is. */
  const focusNext = useRef<string[]>([]);

  useEffect(() => () => stopLook.current(), []);
  // Phrases ignored on another device.
  useEffect(() => {
    if (offline) return;
    let current = true;
    void fetchProseIgnored(projectId).then((lists) => {
      if (current && lists) setIgnored(lists.phrases);
    });
    return () => { current = false; };
  }, [projectId, offline]);
  useEffect(() => {
    const targets = focusNext.current;
    focusNext.current = [];
    for (const target of targets) {
      const element = section.current?.querySelector<HTMLElement>(target);
      if (element) return element.focus();
    }
  }, [ignored]);

  const count = (read: Book, skip: boolean) => {
    stopLook.current();
    book.current = read;
    setOpen(null);
    setError("");
    setLook({ is: "counting" });
    stopLook.current = countPhrases({ texts: read.texts, names: bibleWords(entries), skipDialogue: skip }, (phrases) => {
      setLook(phrases
        ? { is: "found", book: read, phrases }
        : { is: "failed", message: "The phrases couldn't be counted. Reload the page, then look again." });
    });
  };

  // Read when the counting starts, in case it was changed while the chapters were being read.
  const skipNow = useRef(skipDialogue);
  skipNow.current = skipDialogue;

  const start = async () => {
    stopLook.current();
    book.current = null;
    let stopped = false;
    stopLook.current = () => { stopped = true; };
    setOpen(null);
    setError("");
    const list = chapters.map(({ id, title }) => ({ id, title }));
    let done = 0;
    setLook({ is: "reading", done, total: list.length });
    const texts = await mapConcurrent(list, CHAPTER_READ_CONCURRENCY, async ({ id }) => {
      if (stopped) return null;
      const text = await chapterText(id).catch(() => null);
      if (!stopped) setLook({ is: "reading", done: ++done, total: list.length });
      return text;
    });
    if (stopped) return;
    // A count that left a chapter out would be wrong without seeming to be.
    const unread = list.filter((_, i) => texts[i] === null);
    if (unread.length) {
      setLook({
        is: "failed",
        message: `Couldn't read ${namesOf(unread.map((c) => c.title))}, so nothing was counted. Check your connection, then look again.`,
      });
      return;
    }
    count({ chapters: list, texts: texts as string[] }, skipNow.current);
  };

  const stop = () => {
    stopLook.current();
    stopLook.current = () => {};
    book.current = null;
    setLook({ is: "idle", note: "Stopped. Nothing was counted." });
  };

  const changeSkip = (skip: boolean) => {
    setSkipDialogue(skip);
    saveHabitsSkipDialogue(skip);
    if (book.current && (look.is === "counting" || look.is === "found")) count(book.current, skip);
  };

  const setPhraseIgnored = async (phrase: string, ignore: boolean) => {
    if (changing.current) return;
    changing.current = true;
    setError("");
    try {
      const { phrases } = await changeProseIgnored(projectId, "phrases", phrase, ignore, offline);
      // Its button is about to go. Don't take focus from somewhere the writer has moved to since.
      if (section.current?.contains(document.activeElement)) {
        const row = shown.findIndex((p) => p.key === phrase) + 1;
        // The phrase that takes its place, or the one before if it was the last.
        focusNext.current = ignore
          ? [row, row - 1].filter((n) => n > 0).map((n) => `.book-rows > li:nth-child(${n}) .book-row-toggle`)
          : [".habits-ignored > summary"];
        focusNext.current.push(".habits-look");
      }
      if (ignore) setOpen((key) => (key === phrase ? null : key));
      setIgnored(phrases);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      changing.current = false;
    }
  };

  const working = look.is === "reading" || look.is === "counting";
  const found = look.is === "found" ? look : null;
  const shown = useMemo(() => {
    if (!found) return [];
    const skip = new Set(ignored);
    return found.phrases.filter((phrase) => !skip.has(phrase.key)).slice(0, PHRASES_SHOWN);
  }, [found, ignored]);
  /** An ignored phrase as the book spells it, once that's known. */
  const spelled = useMemo(() => new Map(found?.phrases.map((phrase) => [phrase.key, phrase.shown])), [found]);

  const status = look.is === "reading" ? `Reading ${look.done} of ${countOf(look.total, "chapter")}…`
    : look.is === "counting" ? "Counting phrases…"
    : look.is === "idle" ? look.note ?? ""
    : look.is === "failed" ? ""
    : shown.length ? shown.length < PHRASES_SHOWN ? `${countOf(shown.length, "phrase")}, most used first.` : `The ${PHRASES_SHOWN} most used.`
    : found?.phrases.length ? "Every repeated phrase is ignored."
    : "No phrase of three words or more is used four times.";

  return (
    <section className="book-panel book-habits" aria-labelledby="book-habits" ref={section}>
      <h3 id="book-habits">Habits</h3>
      <p className="book-note">
        See what you repeat across the whole book. This reads the chapters as they are on this device, with drafts not saved yet;
        the rest of this page measures saved text only. Your text isn't sent anywhere.
      </p>
      <div className="habits-tools">
        {/* One button throughout, so it keeps focus. The second click of a double-click mustn't stop what the first began. */}
        <button className="btn habits-look" onClick={(e) => { if (e.detail < 2) working ? stop() : void start(); }}>
          {working ? "Stop" : found || look.is === "failed" ? "Look again" : "Look for habits"}
        </button>
        <label>
          <input type="checkbox" checked={skipDialogue} onChange={(e) => changeSkip(e.target.checked)} />
          <span>Skip dialogue</span>
        </label>
      </div>
      {found && <h4 className="habits-list-head">Repeated phrases</h4>}
      <p className="book-note" role="status">{status}</p>
      {look.is === "failed" && <p role="alert">{look.message}</p>}
      {error && <p role="alert">{error}</p>}
      {found && shown.length > 0 && (
        <ol className="book-rows">
          {shown.map((phrase) => (
            <li key={phrase.key} className="book-row">
              <div className="book-row-head">
                <button className="book-row-toggle" aria-expanded={open === phrase.key} onClick={() => setOpen(open === phrase.key ? null : phrase.key)}>
                  <span className="book-row-title">{phrase.shown}:</span>{" "}
                  <span className="book-row-words">{tallyOf(phrase)}</span>
                </button>
                {canIgnore("phrases", phrase.key) && (
                  <button className="btn btn-quiet book-open" aria-label={`Ignore: ${phrase.shown}`} onClick={() => void setPhraseIgnored(phrase.key, true)}>
                    Ignore
                  </button>
                )}
              </div>
              {open === phrase.key && <PhraseUses phrase={phrase} book={found.book} onOpenQuote={onOpenQuote} />}
            </li>
          ))}
        </ol>
      )}
      {ignored.length > 0 && (
        <details className="habits-ignored">
          <summary>Ignored ({ignored.length})</summary>
          <ul>
            {ignored.map((key) => {
              const name = spelled.get(key) ?? key;
              return (
                <li key={key}>
                  <span>{name}</span>
                  <button className="btn btn-quiet" aria-label={`Mark again: ${name}`} onClick={() => void setPhraseIgnored(key, false)}>Mark again</button>
                </li>
              );
            })}
          </ul>
        </details>
      )}
    </section>
  );
}

/** Every use of a phrase with the words around it, under its chapter. */
function PhraseUses({ phrase, book, onOpenQuote }: { phrase: Phrase; book: Book; onOpenQuote: Props["onOpenQuote"] }) {
  const groups = useMemo(() => {
    const byChapter = new Map<number, PhraseUse[]>();
    for (const use of phrase.uses) byChapter.set(use.chapter, [...(byChapter.get(use.chapter) ?? []), use]);
    return [...byChapter].map(([chapter, uses]) => {
      const readable = readableText(book.texts[chapter]);
      return { chapter: book.chapters[chapter], text: book.texts[chapter], uses: uses.map((use) => ({ use, excerpt: excerptOf(readable, use) })) };
    });
  }, [phrase, book]);
  return (
    <div className="habits-uses">
      {groups.map(({ chapter, text, uses }) => (
        <div key={chapter.id}>
          <h5>{chapter.title}</h5>
          <ol className="book-scenes">
            {uses.map(({ use, excerpt }) => (
              <li key={use.from}>
                <button
                  className="book-scene habits-use"
                  onClick={() => {
                    const { quote, occurrence } = quoteOf(text, use);
                    onOpenQuote(chapter.id, quote, occurrence);
                  }}
                >
                  <span>{excerpt.before}<strong>{excerpt.text}</strong>{excerpt.after}</span>
                </button>
              </li>
            ))}
          </ol>
        </div>
      ))}
    </div>
  );
}

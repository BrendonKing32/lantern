import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { mapConcurrent } from "../../shared/concurrency";
import { lensWord } from "../../shared/lensWords";
import { canIgnore } from "../../shared/proseIgnored";
import { dialogueRanges } from "../../shared/dialogue";
import { bibleWords, findLinks } from "../../shared/wikilinks";
import type { ChapterMeta, GuideEntry } from "../../shared/types";
import {
  CROWDED_CHAPTERS, CROWDED_LENGTH, CROWDED_SHOWN, endExcerpt, excerptOf, findHabits, PHRASES_SHOWN, quoteOf,
  type ChapterEnd, type CrowdedChapter, type CrowdedWord, type Habits, type HabitsInput, type Phrase, type PhraseUse,
} from "../bookHabits";
import { chaptersChanged, holdOnPage, topOnPage, type HabitsBook, type HabitsResults, type KeptHabits } from "../bookHabitsKept";
import { habitsSkipDialogue, saveHabitsSkipDialogue } from "../bookHabitsSettings";
import { countOf } from "../bookStructure";
import { changeLensWords, fetchLensWords, savedLensWords } from "../lensWords";
import { changeProseIgnored, fetchProseIgnored, savedProseIgnored } from "../proseIgnored";
import { echoes, echoKey } from "../proseLens/echoes";
import { readableText } from "../proseLens/readable";
import { readLensOptions } from "../proseLensSettings";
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
  /** Open a chapter at a word with **Lens: Echoes** on. `note` is for the writer when the lens won't mark it. */
  onOpenEcho: (chapterId: string, quote: string, occurrence: number, note: string | null) => void;
  /** Where results stay while the novel is open. A new one starts with none. */
  kept: KeptHabits;
}

type Look =
  | { is: "idle"; note?: string }
  | { is: "reading"; done: number; total: number }
  | { is: "counting" }
  | { is: "failed"; message: string }
  | { is: "found"; book: HabitsBook; habits: Habits };

/** "“One”, “Two” and 3 other chapters". */
export function namesOf(titles: string[]): string {
  const quoted = titles.map((title) => `“${title}”`);
  if (quoted.length === 1) return quoted[0];
  if (quoted.length <= 3) return `${quoted.slice(0, -1).join(", ")} and ${quoted[quoted.length - 1]}`;
  return `${quoted.slice(0, 2).join(", ")} and ${quoted.length - 2} other chapters`;
}

export const tallyOf = (phrase: Phrase) => `${countOf(phrase.uses.length, "time")} in ${countOf(phrase.chapters, "chapter")}`;

/** "14 times here, 9 in the rest of the book". */
export const crowdedTally = ({ uses, elsewhere }: CrowdedWord) =>
  `${countOf(uses.length, "time")} here, ${elsewhere ? elsewhere.toLocaleString() : "none"} in the rest of the book`;

/** "4 of 32 chapters open with speech, and 1 closes with it." */
export function speechLine(openings: ChapterEnd[], endings: ChapterEnd[]): string {
  const [opens, closes] = [openings, endings].map((ends) => ends.filter((end) => end.speech).length);
  const open = opens ? `${opens} of ${countOf(openings.length, "chapter")} ${opens === 1 ? "opens" : "open"}` : "No chapter opens";
  return `${open} with speech, and ${closes || "none"} ${closes === 1 ? "closes" : "close"} with it.`;
}

/**
 * The use of a crowded word to open the chapter at: the first that Echoes marks as it's set now, or
 * else the first, and a note saying why nothing marks it. Echoes marks only uses near each other, and
 * its own Skip dialogue may be on when the one here is off.
 */
export function echoToOpen(text: string, word: CrowdedWord, entries: GuideEntry[], ignored: string[]): { use: PhraseUse; note: string | null } {
  const options = readLensOptions();
  const marks = echoes.find({
    text, options, own: [], readable: readableText(text), dialogue: dialogueRanges(text), links: findLinks(text),
    names: bibleWords(entries), ignored: new Set(ignored),
  });
  const marked = word.uses.find((use) => marks.some((mark) => mark.from < use.to && mark.to > use.from));
  if (marked) return { use: marked, note: null };
  const outsideSpeech = options.skipDialogue ? " outside speech" : "";
  const more = options.skipDialogue || options.echoDistance < 150 ? " Options in its bar can widen that." : "";
  return {
    use: word.uses[0],
    note: `Echoes doesn't mark “${word.shown}” here. It marks uses${outsideSpeech} within ${options.echoDistance} words of each other.${more}`,
  };
}

/**
 * Count off the main thread. The worker's file may not be on this device yet when it's
 * offline; then they're counted here, which holds the page up for a moment. Null if neither works.
 * What it returns ends it, and then nothing comes back.
 */
function countHabits(input: HabitsInput, done: (habits: Habits | null) => void): () => void {
  let worker: Worker | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const countHere = () => {
    worker?.terminate();
    // Once the page has had a chance to say it's counting.
    timer = setTimeout(() => {
      let habits: Habits | null = null;
      try {
        habits = findHabits(input);
      } catch {
        // Said by the caller.
      }
      done(habits);
    }, 50);
  };
  try {
    worker = new Worker(new URL("../bookHabits.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }: MessageEvent<Habits>) => {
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
export function BookHabits({ projectId, chapters, entries, offline, onOpenQuote, onOpenEcho, kept }: Props) {
  /** What was here when the writer left. */
  const [left] = useState(() => kept.current);
  const [skipDialogue, setSkipDialogue] = useState(habitsSkipDialogue);
  const [look, setLook] = useState<Look>(() => (!left ? { is: "idle" }
    : left.habits && left.skipDialogue === skipDialogue ? { is: "found", book: left.book, habits: left.habits }
    : { is: "counting" }));
  const [open, setOpen] = useState<string | null>(left?.open ?? null);
  const [ends, setEnds] = useState<HabitsResults["ends"]>(left?.ends ?? "openings");
  const [lists, setLists] = useState(() => savedProseIgnored(projectId));
  const ignored = lists.phrases;
  /** My words, which a phrase can be added to. */
  const [own, setOwn] = useState(savedLensWords);
  /** The results the chapters have changed since, if they have. */
  const [changedSince, setChangedSince] = useState<HabitsBook | null>(null);
  const [error, setError] = useState("");
  /** Ends the look that is running. */
  const stopLook = useRef(() => {});
  /** The book being counted, so Skip dialogue can count it again without reading it again. */
  const book = useRef<HabitsBook | null>(left?.book ?? null);
  const results = useRef<HTMLDivElement>(null);
  const section = useRef<HTMLElement>(null);
  const changing = useRef(false);
  /** Where focus goes once a button that had it is gone: the first of these there is. */
  const focusNext = useRef<string[]>([]);

  useEffect(() => {
    // Skip dialogue was changed and the count hadn't finished when the writer left.
    if (left && look.is === "counting") count(left.book, skipDialogue);
    return () => stopLook.current();
    // Only on coming back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Before the layout effect below, whose cleanup adds the place on the page as the writer leaves.
  useLayoutEffect(() => {
    const read = look.is === "found" ? look.book : look.is === "counting" ? book.current : null;
    kept.current = read && { book: read, skipDialogue, habits: look.is === "found" ? look.habits : null, open, ends, top: null };
  }, [kept, look, skipDialogue, open, ends]);
  useLayoutEffect(() => {
    const top = left?.top ?? null;
    const hold = top !== null && results.current ? holdOnPage(results.current, top) : null;
    return () => {
      if (kept.current && results.current) kept.current.top = hold?.held() ? top : topOnPage(results.current);
      hold?.stop();
    };
  }, [kept, left]);
  const readBook = look.is === "found" ? look.book : null;
  useEffect(() => {
    if (!readBook) return;
    let current = true;
    void chaptersChanged(readBook, chapters).then((changed) => {
      if (current) setChangedSince(changed ? readBook : null);
    });
    return () => { current = false; };
  }, [readBook, chapters]);
  // Phrases, and words in Echoes, ignored on another device.
  useEffect(() => {
    if (offline) return;
    let current = true;
    void fetchProseIgnored(projectId).then((fetched) => {
      if (current && fetched) setLists(fetched);
    });
    void fetchLensWords().then((words) => {
      if (current && words) setOwn(words);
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
  }, [lists]);

  const count = (read: HabitsBook, skip: boolean) => {
    stopLook.current();
    book.current = read;
    setOpen(null);
    setError("");
    setLook({ is: "counting" });
    stopLook.current = countHabits({ texts: read.texts, names: bibleWords(entries), skipDialogue: skip }, (habits) => {
      setLook(habits
        ? { is: "found", book: read, habits }
        : { is: "failed", message: "The book couldn't be counted. Reload the page, then look again." });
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
    const list = chapters.map(({ id, title, version }) => ({ id, title, version }));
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
      const changed = await changeProseIgnored(projectId, "phrases", phrase, ignore, offline);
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
      setLists(changed);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      changing.current = false;
    }
  };

  /** Added in its most common spelling, as it's listed. */
  const addToMyWords = async (phrase: string, row: number) => {
    if (changing.current) return;
    changing.current = true;
    setError("");
    try {
      const words = await changeLensWords(phrase, true, offline);
      // Its button is about to go.
      if (section.current?.contains(document.activeElement)) {
        section.current.querySelector<HTMLElement>(`.book-rows > li:nth-child(${row + 1}) .book-row-toggle`)?.focus();
      }
      setOwn(words);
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
    return found.habits.phrases.filter((phrase) => !skip.has(phrase.key)).slice(0, PHRASES_SHOWN);
  }, [found, ignored]);
  /** An ignored phrase as the book spells it, once that's known. */
  const spelled = useMemo(() => new Map(found?.habits.phrases.map((phrase) => [phrase.key, phrase.shown])), [found]);

  const crowded = useMemo(() => {
    const skip = new Set(lists.echoes.map(echoKey));
    return found?.habits.crowded
      ?.map(({ chapter, words }) => ({ chapter, words: words.filter((word) => !skip.has(word.key)).slice(0, CROWDED_SHOWN) }))
      .filter(({ words }) => words.length) ?? [];
  }, [found, lists]);

  const titles = useMemo(() => new Map(chapters.map((chapter) => [chapter.id, chapter.title])), [chapters]);
  /** A chapter's title as it is now, or as it was when it was read if it's no longer in the novel. */
  const titleOf = (chapter: number) => {
    const { id, title } = found!.book.chapters[chapter];
    return titles.get(id) ?? title;
  };
  /** Open a chapter unless it has been deleted since: another one would open in its place. */
  const opening = (chapter: number, go: (id: string, text: string) => void) => {
    const { id } = found!.book.chapters[chapter];
    if (titles.has(id)) return go(id, found!.book.texts[chapter]);
    setError(`“${titleOf(chapter)}” is no longer in the novel. Choose Look again to count the chapters as they are now.`);
  };
  const openPlace = (place: PhraseUse) => opening(place.chapter, (id, text) => {
    const { quote, occurrence } = quoteOf(text, place);
    onOpenQuote(id, quote, occurrence);
  });
  const openWord = (word: CrowdedWord) => opening(word.uses[0].chapter, (id, text) => {
    const { use, note } = echoToOpen(text, word, entries, lists.echoes);
    const { quote, occurrence } = quoteOf(text, use);
    onOpenEcho(id, quote, occurrence, note);
  });

  const status = look.is === "reading" ? `Reading ${look.done} of ${countOf(look.total, "chapter")}…`
    : look.is === "counting" ? "Counting…"
    : look.is === "idle" ? look.note ?? ""
    : look.is === "failed" ? ""
    : shown.length ? shown.length < PHRASES_SHOWN ? `${countOf(shown.length, "phrase")}, most used first.` : `The ${PHRASES_SHOWN} most used.`
    : found?.habits.phrases.length ? "Every repeated phrase is ignored."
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
      {found && found.book === changedSince && (
        <p className="habits-changed">
          Chapters may have changed since these were counted. The results are for the text as it was then. <strong>Look again</strong> counts it as
          it is now.
        </p>
      )}
      {look.is === "failed" && <p role="alert">{look.message}</p>}
      {error && <p role="alert">{error}</p>}
      <div ref={results}>
      {found && <h4 className="habits-list-head">Repeated phrases</h4>}
      <p className="book-note" role="status">{status}</p>
      {found && shown.length > 0 && (
        <ol className="book-rows">
          {shown.map((phrase, row) => {
            // One of more than five words can't go on My words.
            const word = lensWord(phrase.shown);
            return (
            <li key={phrase.key} className="book-row">
              <div className="book-row-head">
                <button className="book-row-toggle" aria-expanded={open === phrase.key} onClick={() => setOpen(open === phrase.key ? null : phrase.key)}>
                  <span className="book-row-title">{phrase.shown}:</span>{" "}
                  <span className="book-row-words">{tallyOf(phrase)}</span>
                </button>
                {word !== null && (own?.includes(word)
                  ? <span className="habits-own">In My words</span>
                  : (
                    <button className="btn btn-quiet book-open" aria-label={`Add to My words: ${phrase.shown}`} onClick={() => void addToMyWords(word, row)}>
                      Add to My words
                    </button>
                  ))}
                {canIgnore("phrases", phrase.key) && (
                  <button className="btn btn-quiet book-open" aria-label={`Ignore: ${phrase.shown}`} onClick={() => void setPhraseIgnored(phrase.key, true)}>
                    Ignore
                  </button>
                )}
              </div>
              {open === phrase.key && <PhraseUses phrase={phrase} texts={found.book.texts} titleOf={titleOf} onOpen={openPlace} />}
            </li>
            );
          })}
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
      {found && (
        <>
          <CrowdedWords crowded={crowded} all={found.habits.crowded} titleOf={titleOf} onOpen={openWord} />
          <OpeningsAndEndings habits={found.habits} texts={found.book.texts} shown={ends} onShow={setEnds} titleOf={titleOf} onOpen={openPlace} />
        </>
      )}
      </div>
    </section>
  );
}

/** Every use of a phrase with the words around it, under its chapter. */
function PhraseUses({ phrase, texts, titleOf, onOpen }: {
  phrase: Phrase; texts: string[]; titleOf: (chapter: number) => string; onOpen: (use: PhraseUse) => void;
}) {
  const groups = useMemo(() => {
    const byChapter = new Map<number, PhraseUse[]>();
    for (const use of phrase.uses) byChapter.set(use.chapter, [...(byChapter.get(use.chapter) ?? []), use]);
    return [...byChapter].map(([chapter, uses]) => {
      const readable = readableText(texts[chapter]);
      return { chapter, uses: uses.map((use) => ({ use, excerpt: excerptOf(readable, use) })) };
    });
  }, [phrase, texts]);
  return (
    <div className="habits-uses">
      {groups.map(({ chapter, uses }) => (
        <div key={chapter}>
          <h5>{titleOf(chapter)}</h5>
          <ol className="book-scenes">
            {uses.map(({ use, excerpt }) => (
              <li key={use.from}>
                <button className="book-scene habits-use" onClick={() => onOpen(use)}>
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

/** The words that crowd each chapter. `all` has the ignored ones too, and is null when there's too little to compare. */
function CrowdedWords({ crowded, all, titleOf, onOpen }: {
  crowded: CrowdedChapter[]; all: CrowdedChapter[] | null; titleOf: (chapter: number) => string; onOpen: (word: CrowdedWord) => void;
}) {
  return (
    <section aria-labelledby="habits-crowded">
      <h4 className="habits-list-head" id="habits-crowded">Crowded words</h4>
      <p className="book-note">
        {all === null ? `This compares each chapter with the rest of the book, so it needs ${CROWDED_CHAPTERS} chapters with text.`
          : crowded.length ? "Words a chapter uses much more than the rest of the book does. Select one to open the chapter with Lens: Echoes on."
          : all.length ? "Every crowded word is ignored in Echoes."
          : `No word crowds a chapter of ${CROWDED_LENGTH} words or more.`}
      </p>
      {crowded.length > 0 && (
        <div className="habits-uses">
          {crowded.map(({ chapter, words }) => (
            <div key={chapter}>
              <h5>{titleOf(chapter)}</h5>
              <ul className="book-scenes">
                {words.map((word) => (
                  <li key={word.key}>
                    <button className="book-scene" onClick={() => onOpen(word)}>
                      <span className="book-row-title">{word.shown}:</span>{" "}
                      <span className="book-row-words">{crowdedTally(word)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/** The first sentence of every chapter, or the last, with those that are alike marked. */
function OpeningsAndEndings({ habits, texts, shown, onShow, titleOf, onOpen }: {
  habits: Habits; texts: string[]; shown: HabitsResults["ends"]; onShow: (shown: HabitsResults["ends"]) => void;
  titleOf: (chapter: number) => string; onOpen: (end: ChapterEnd) => void;
}) {
  const { openings, endings } = habits.ends;
  const list = habits.ends[shown];
  const rows = useMemo(() => list.map((end) => ({ end, excerpt: endExcerpt(readableText(texts[end.chapter]), end) })), [list, texts]);
  return (
    <section aria-labelledby="habits-ends">
      <h4 className="habits-list-head" id="habits-ends">Openings and endings</h4>
      {openings.length === 0 ? <p className="book-note">No chapter has any text yet.</p> : (
        <>
          <p className="book-note">
            {speechLine(openings, endings)} Speech is always included here. Chapters whose {shown === "openings" ? "first" : "last"} two words
            are the same are marked.
          </p>
          <div className="habits-switch" role="group" aria-label="Openings or endings">
            {(["openings", "endings"] as const).map((which) => (
              <button key={which} className={`btn btn-quiet${shown === which ? " is-on" : ""}`} aria-pressed={shown === which} onClick={() => onShow(which)}>
                {which === "openings" ? "Openings" : "Endings"}
              </button>
            ))}
          </div>
          <ol className="habits-ends">
            {rows.map(({ end, excerpt }) => (
              <li key={end.chapter}>
                <button className="book-scene habits-end" onClick={() => onOpen(end)}>
                  <span className="habits-end-title">{titleOf(end.chapter)}</span>
                  {end.alike.length > 0 && (
                    <span className="book-mark">{shown === "openings" ? "Opens" : "Closes"} like {namesOf(end.alike.map(titleOf))}</span>
                  )}
                  <span className="habits-use">
                    {excerpt.before}{end.alike.length > 0 ? <strong>{excerpt.text}</strong> : excerpt.text}{excerpt.after}
                  </span>
                </button>
              </li>
            ))}
          </ol>
        </>
      )}
    </section>
  );
}

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { SpellingChoice } from "../../shared/spellings";
import type { ChapterMeta, Dialect, GuideEntry } from "../../shared/types";
import { bibleWords } from "../../shared/wikilinks";
import { quoteOf } from "../bookHabits";
import { chaptersChanged, holdOnPage, topOnPage, type HabitsBook, type KeptHabits } from "../bookHabitsKept";
import { countInWorker, readChapters } from "../bookReading";
import { countOf } from "../bookStructure";
import { chooseSpelling, fetchSpellingChoices, savedSpellingChoices } from "../spellingChoices";
import { commoner, findSpellings, PAIRS_SHOWN, rarer, type SpellingForm, type SpellingKind, type SpellingPair, type SpellingUse } from "../spellings";
import { namesOf } from "./BookHabits";
import { BookUses } from "./BookUses";

/** Uses of one spelling listed before **Show all**. */
const USES_SHOWN = 50;
/** How far down the desk this section starts when the style sheet opens it. */
const SECTION_TOP = 16;

interface Props {
  projectId: string;
  /** In reading order. */
  chapters: ChapterMeta[];
  /** The Story Guide entries links can reach. Two of their names aren't one name spelled two ways. */
  entries: GuideEntry[];
  dialect: Dialect;
  /** Choosing needs a connection. */
  offline: boolean;
  onOpenQuote: (chapterId: string, quote: string, occurrence: number) => void;
  /** Where results stay while the novel is open. */
  kept: KeptHabits;
}

type Look =
  | { is: "idle"; note?: string }
  | { is: "reading"; done: number; total: number }
  | { is: "counting" }
  | { is: "failed"; message: string }
  | { is: "found"; book: HabitsBook; pairs: SpellingPair[] };

const KINDS: Record<SpellingKind, string> = { hyphens: "Hyphens", usuk: "US and UK spelling", accents: "Accents", names: "Names" };

/** "grey 41 times, gray 2 times. US and UK spelling." */
export const pairLine = ({ kind, forms }: SpellingPair) =>
  `${forms.map(({ shown, uses }) => `${shown} ${countOf(uses.length, "time")}`).join(", ")}. ${KINDS[kind]}.`;

/** "grey, not gray", or "café or cafe" when both are right. */
export function choiceLine({ pair, keep }: SpellingChoice, found?: SpellingPair): string {
  const shown = pair.split("\n").map((spelling) => found?.forms.find((form) => form.spelling === spelling)?.shown ?? spelling);
  if (keep === null) return shown.join(" or ");
  const kept = pair.split("\n").indexOf(keep);
  return `${shown[kept]}, not ${shown[1 - kept]}`;
}

/** The pairs found, by what has been chosen. A pair is found only while the book has both, so one that is kept still has uses against it. */
export function groupPairs(pairs: SpellingPair[], choices: SpellingChoice[]) {
  const chosen = new Map(choices.map((choice) => [choice.pair, choice]));
  const against = pairs.filter(({ key }) => chosen.get(key)?.keep != null);
  const listed = new Set(against.map(({ key }) => key));
  return {
    against,
    toDecide: pairs.filter(({ key }) => !chosen.has(key)),
    decided: choices.filter(({ pair }) => !listed.has(pair)),
  };
}

/** Spellings, in Analytics → Book: words the book spells two ways, and which one the writer keeps. It changes no text. */
export function BookSpellings({ projectId, chapters, entries, dialect, offline, onOpenQuote, kept }: Props) {
  /** What was here when the writer left. Habits is above this, so if it has results too, it puts the page back. */
  const [left] = useState(() => kept.spellings ?? null);
  const [holds] = useState(() => !kept.current);
  /** Whether the writer came here from the style sheet, so the page opens at this section. */
  const [sent] = useState(() => !!kept.atSpellings);
  const [look, setLook] = useState<Look>(() => (left ? { is: "found", book: left.book, pairs: left.pairs } : { is: "idle" }));
  const [open, setOpen] = useState<string | null>(left?.open ?? null);
  const [choices, setChoices] = useState(() => savedSpellingChoices(projectId));
  const [changedSince, setChangedSince] = useState<HabitsBook | null>(null);
  const [error, setError] = useState("");
  /** Ends the look that is running. */
  const stopLook = useRef(() => {});
  const results = useRef<HTMLDivElement>(null);
  const section = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const changing = useRef(false);
  /** Where focus goes once a button that had it is gone: the first of these there is. */
  const focusNext = useRef<string[]>([]);

  useEffect(() => () => stopLook.current(), []);
  // Before the layout effect below, whose cleanup adds the place on the page as the writer leaves.
  useLayoutEffect(() => {
    kept.spellings = look.is === "found" ? { book: look.book, pairs: look.pairs, open, top: null } : null;
  }, [kept, look, open]);
  useLayoutEffect(() => {
    const top = left?.top ?? null;
    const hold = sent && section.current ? holdOnPage(section.current, SECTION_TOP)
      : holds && top !== null && results.current ? holdOnPage(results.current, top) : null;
    if (sent) {
      kept.atSpellings = false;
      heading.current?.focus({ preventScroll: true });
    }
    return () => {
      if (kept.spellings && results.current) kept.spellings.top = hold?.held() && !sent ? top : topOnPage(results.current);
      hold?.stop();
    };
  }, [kept, left, holds, sent]);
  const readText = look.is === "found" ? look.book : null;
  useEffect(() => {
    if (!readText) return;
    let current = true;
    void chaptersChanged(readText, chapters).then((changed) => {
      if (current) setChangedSince(changed ? readText : null);
    });
    return () => { current = false; };
  }, [readText, chapters]);
  // Choices made on another device.
  useEffect(() => {
    if (offline) return;
    let current = true;
    void fetchSpellingChoices(projectId).then((fetched) => {
      if (current && fetched) setChoices(fetched);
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
  }, [choices]);

  const start = async () => {
    stopLook.current();
    let stopped = false;
    stopLook.current = () => { stopped = true; };
    setOpen(null);
    setError("");
    const read = await readChapters(chapters, () => stopped, (done, total) => setLook({ is: "reading", done, total }));
    if (!read) return;
    if ("unread" in read) {
      setLook({
        is: "failed",
        message: `Couldn't read ${namesOf(read.unread)}, so nothing was compared. Check your connection, then look again.`,
      });
      return;
    }
    setLook({ is: "counting" });
    const input = { texts: read.book.texts, names: bibleWords(entries), british: dialect === "british" };
    stopLook.current = countInWorker({ spellings: input }, () => findSpellings(input), (pairs) => {
      setLook(pairs
        ? { is: "found", book: read.book, pairs }
        : { is: "failed", message: "The book couldn't be compared. Reload the page, then look again." });
    });
  };

  const stop = () => {
    stopLook.current();
    stopLook.current = () => {};
    setLook({ is: "idle", note: "Stopped. Nothing was compared." });
  };

  const found = look.is === "found" ? look : null;
  const { against, toDecide, decided } = useMemo(() => groupPairs(found?.pairs ?? [], choices), [found, choices]);
  const byKey = useMemo(() => new Map(found?.pairs.map((pair) => [pair.key, pair])), [found]);
  const shown = toDecide.slice(0, PAIRS_SHOWN);

  const choose = async (pair: string, keep: string | null | undefined) => {
    if (changing.current) return;
    changing.current = true;
    setError("");
    try {
      const changed = await chooseSpelling(projectId, pair, keep, offline);
      // Its button is about to go. Don't take focus from somewhere the writer has moved to since.
      if (section.current?.contains(document.activeElement)) {
        const row = shown.findIndex(({ key }) => key === pair) + 1;
        const at = (key: string) => `[data-pair="${CSS.escape(key)}"]`;
        focusNext.current = [
          // Where the pair has gone, or else the one that takes its place, or the one before if it was the last.
          at(pair), ...[shown[row], shown[row - 2]].filter((next) => next && row > 0).map(({ key }) => at(key)),
          ".spellings-decided > summary", ".spellings-look",
        ];
      }
      if (keep === null) setOpen((key) => (key === pair ? null : key));
      setChoices(changed);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      changing.current = false;
    }
  };

  const titles = useMemo(() => new Map(chapters.map((chapter) => [chapter.id, chapter.title])), [chapters]);
  /** A chapter's title as it is now, or as it was when it was read if it's no longer in the novel. */
  const titleOf = (chapter: number) => {
    const { id, title } = found!.book.chapters[chapter];
    return titles.get(id) ?? title;
  };
  const openUse = (use: SpellingUse) => {
    const { id } = found!.book.chapters[use.chapter];
    // Another chapter would open in place of one deleted since.
    if (!titles.has(id)) {
      setError(`“${titleOf(use.chapter)}” is no longer in the novel. Choose Look again to compare the chapters as they are now.`);
      return;
    }
    const { quote, occurrence } = quoteOf(found!.book.texts[use.chapter], use);
    onOpenQuote(id, quote, occurrence);
  };

  const working = look.is === "reading" || look.is === "counting";
  const undecided = against.length + toDecide.length;
  const status = look.is === "reading" ? `Reading ${look.done} of ${countOf(look.total, "chapter")}…`
    : look.is === "counting" ? "Comparing…"
    : look.is === "idle" ? look.note ?? ""
    : look.is === "failed" ? ""
    : !look.pairs.length ? "No word is spelled two ways."
    : !undecided ? "Every word spelled two ways is decided."
    : `${countOf(undecided, "word")} spelled two ways.${toDecide.length > PAIRS_SHOWN ? ` The ${PAIRS_SHOWN} likeliest slips are listed.` : ""}`;

  const rows = (pairs: SpellingPair[]) => (
    <ol className="book-rows">
      {pairs.map((pair) => (
        <li key={pair.key} className="book-row">
          <div className="book-row-head">
            <button className="book-row-toggle" data-pair={pair.key} aria-expanded={open === pair.key} onClick={() => setOpen(open === pair.key ? null : pair.key)}>
              {pairLine(pair)}
            </button>
          </div>
          {open === pair.key && (
            <PairDetail pair={pair} choice={choices.find((choice) => choice.pair === pair.key)} texts={found!.book.texts}
              titleOf={titleOf} onOpen={openUse} onChoose={(keep) => void choose(pair.key, keep)} />
          )}
        </li>
      ))}
    </ol>
  );

  return (
    <section className="book-panel book-spellings" aria-labelledby="book-spellings" ref={section}>
      <h3 id="book-spellings" ref={heading} tabIndex={-1}>Spellings</h3>
      <p className="book-note">
        Find words this book spells two ways, such as “grey” and “gray”, and choose which to keep. Like Habits, this reads the chapters as they
        are on this device, and your text isn't sent anywhere.
      </p>
      <div className="habits-tools">
        {/* One button throughout, so it keeps focus. The second click of a double-click mustn't stop what the first began. */}
        <button className="btn spellings-look" onClick={(e) => { if (e.detail < 2) working ? stop() : void start(); }}>
          {working ? "Stop" : found || look.is === "failed" ? "Look again" : "Look for spellings"}
        </button>
      </div>
      {found && found.book === changedSince && (
        <p className="habits-changed">
          Chapters may have changed since these were compared. The results are for the text as it was then. <strong>Look again</strong> compares it
          as it is now.
        </p>
      )}
      {look.is === "failed" && <p role="alert">{look.message}</p>}
      {error && <p role="alert">{error}</p>}
      <div ref={results}>
        <p className="book-note" role="status">{status}</p>
        {against.length > 0 && (
          <section aria-labelledby="spellings-against">
            <h4 className="habits-list-head" id="spellings-against">Against your choice</h4>
            {rows(against)}
          </section>
        )}
        {toDecide.length > 0 && (
          <section aria-labelledby="spellings-decide">
            <h4 className="habits-list-head" id="spellings-decide">To decide</h4>
            {rows(shown)}
          </section>
        )}
        {decided.length > 0 && (
          <details className="habits-ignored spellings-decided">
            <summary>Decided ({decided.length})</summary>
            <ul>
              {decided.map((choice) => {
                const line = choiceLine(choice, byKey.get(choice.pair));
                return (
                  <li key={choice.pair}>
                    <span>{line}</span>
                    <button className="btn btn-quiet" aria-label={`Decide again: ${line}`} onClick={() => void choose(choice.pair, undefined)}>
                      Decide again
                    </button>
                  </li>
                );
              })}
            </ul>
          </details>
        )}
      </div>
    </section>
  );
}

/** What can be chosen for a pair, and every use of both, the rarer first unless it's the one kept. */
function PairDetail({ pair, choice, texts, titleOf, onOpen, onChoose }: {
  pair: SpellingPair; choice: SpellingChoice | undefined; texts: string[]; titleOf: (chapter: number) => string;
  onOpen: (use: SpellingUse) => void; onChoose: (keep: string | null | undefined) => void;
}) {
  const inOrder = [rarer(pair), commoner(pair)];
  // What goes against a choice comes first, however often it's used.
  if (choice && inOrder[0].spelling === choice.keep) inOrder.reverse();
  return (
    <div className="spellings-detail">
      <div className="spellings-choices">
        {choice ? (
          <>
            <span>You keep {choiceLine(choice, pair)}.</span>
            <button className="btn btn-quiet" onClick={() => onChoose(undefined)}>Decide again</button>
          </>
        ) : (
          <>
            {pair.forms.map(({ spelling, shown }) => (
              <button key={spelling} className="btn" onClick={() => onChoose(spelling)}>Keep {shown}</button>
            ))}
            <button className="btn btn-quiet" onClick={() => onChoose(null)}>Both are right</button>
          </>
        )}
      </div>
      {inOrder.map((form) => (
        <FormUses key={form.spelling} form={form} texts={texts} titleOf={titleOf} onOpen={onOpen} />
      ))}
    </div>
  );
}

function FormUses({ form: { shown, uses }, texts, titleOf, onOpen }: {
  form: SpellingForm; texts: string[]; titleOf: (chapter: number) => string; onOpen: (use: SpellingUse) => void;
}) {
  const [all, setAll] = useState(false);
  const listed = useMemo(() => (all ? uses : uses.slice(0, USES_SHOWN)), [all, uses]);
  return (
    <section aria-label={shown}>
      <p className="spellings-form">{shown}, {countOf(uses.length, "time")}</p>
      <BookUses uses={listed} texts={texts} titleOf={titleOf} onOpen={onOpen} noteOf={(use) => (use.speech ? "In speech" : null)} />
      {listed.length < uses.length && (
        <button className="btn btn-quiet" onClick={() => setAll(true)}>Show all {uses.length.toLocaleString()}</button>
      )}
    </section>
  );
}

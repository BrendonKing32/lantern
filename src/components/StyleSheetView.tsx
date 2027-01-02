import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { ProjectDetail } from "../../shared/types";
import { MAX_STYLE_RULES_CHARS } from "../../shared/styleSheet";
import { mapConcurrent } from "../../shared/concurrency";
import type { SpellingChoice } from "../../shared/spellings";
import { bibleWords } from "../../shared/wikilinks";
import type { HabitsBook, SpellingsResults } from "../bookHabitsKept";
import { countInWorker } from "../bookReading";
import { fetchSpellingChoices, savedSpellingChoices } from "../spellingChoices";
import { findSpellings, type SpellingPair } from "../spellings";
import { chapterText, loadBible, loadNovelSeriesGuide } from "../sync";
import { grammarLists, syncGrammarLists } from "../grammarLists";
import { copyRich, runHtml } from "../letters";
// With the page, which is itself loaded on demand, so a sheet can be saved offline once it has opened.
import { exportStyleSheet } from "../export";
import {
  bookCasing, firstMentions, previewSheet, sheetChapter, sheetClipboard, sheetEntries, sheetSections, spellingLine, withTick,
  type BookCasing, type FirstMentions, type SheetChapter, type SheetEntry, type SheetRow,
} from "../export/styleSheet";
import { useStyleSheet } from "./useStyleSheet";

interface Book {
  entries: SheetEntry[];
  chapters: SheetChapter[];
  found: FirstMentions;
  dictionary: string[];
  /** The choices made in Spellings. */
  choices: SpellingChoice[];
  casing: BookCasing;
  /** What Spellings needs to look for words still to decide, or null if a chapter couldn't be read. */
  compare: { book: HabitsBook; names: Set<string> } | null;
  /** What couldn't be had, in the writer's words. */
  missing: string[];
}

const nextTurn = () => new Promise<void>((resolve) => { setTimeout(resolve); });

/** "“Oil” and “Harbour”" */
const titles = (list: string[]) => new Intl.ListFormat("en").format(list.map((t) => `“${t}”`));

async function readBook(detail: ProjectDetail): Promise<Book> {
  const { id, created_at } = detail.project;
  const online = navigator.onLine;
  const [own, series, texts, fetched] = await Promise.all([
    loadBible(id).then((r) => r.data, () => null),
    loadNovelSeriesGuide(id).then((r) => r.data, () => null),
    mapConcurrent(detail.chapters, 6, (c) => chapterText(c.id).catch(() => null)),
    online ? fetchSpellingChoices(id) : null,
    online ? syncGrammarLists(id, created_at).catch(() => {}) : undefined,
  ]);
  const entries = sheetEntries(own ?? [], series?.entries ?? []);
  const chapters = detail.chapters.map((c, i) => sheetChapter(c, texts[i]));
  const unread = chapters.filter((c) => c.text === null).map((c) => c.title);
  const missing: string[] = [];
  if (!own) missing.push("The Story Guide couldn't be read, so the sheet has none of its names. Connect, then open the style sheet again.");
  if (!series) missing.push("If this novel is in a series, the names from the series' Story Guide couldn't be read and aren't in the sheet. Connect, then open the style sheet again.");
  if (unread.length) {
    missing.push(`${titles(unread)} couldn't be read, so the sheet doesn't say where names first appear.${
      series?.series ? " A series name that is only there is missing." : ""} Connect, then open the style sheet again.`);
  }
  if (online && !fetched) {
    missing.push("Your choices from Spellings couldn't be loaded, so the sheet has the ones this device last had. Connect, then open the style sheet again.");
  }
  return {
    entries, chapters, found: await firstMentions(entries, chapters, nextTurn), dictionary: grammarLists(id).words,
    choices: fetched ?? savedSpellingChoices(id), casing: bookCasing(chapters),
    compare: unread.length ? null : {
      book: { chapters: detail.chapters.map(({ id, title, version }) => ({ id, title, version })), texts: texts as string[] },
      names: bibleWords([...own ?? [], ...series?.entries ?? []]),
    },
    missing,
  };
}

function useOnline() {
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  return online;
}

interface Props {
  detail: ProjectDetail;
  onBack: () => void;
  /** Go to Spellings with the words found here. */
  onDecide: (found: Pick<SpellingsResults, "book" | "pairs">) => void;
  /** Set to what must happen before the page closes; it answers false to stay. */
  leaving: RefObject<(() => Promise<boolean>) | null>;
}

/** **Export → Style sheet**: names, spellings, other words and rules on a page for a copy editor. */
export function StyleSheetView({ detail, onBack, onDecide, leaving }: Props) {
  const online = useOnline();
  const sheet = useStyleSheet(detail.project.id, online);
  const [book, setBook] = useState<Book | null>(null);
  /** Every word the book spells two ways, once they've been looked for. */
  const [pairs, setPairs] = useState<SpellingPair[]>([]);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const { title, dialect } = detail.project;
  // The button that opened this has gone, so the keyboard starts from the top of the page.
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);

  useEffect(() => {
    let live = true;
    readBook(detail).then((b) => { if (live) setBook(b); }, () => { if (live) setFailed(true); });
    return () => { live = false; };
    // Read once for each opening, so a name can't come or go while the writer is ticking.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail.project.id]);

  // Spellings may not have been looked at, or not since the book changed, so this looks for itself.
  useEffect(() => {
    if (!book?.compare) return;
    const input = { texts: book.compare.book.texts, names: book.compare.names, british: dialect === "british" };
    // If it can't be compared there is nothing to say: the sheet is right without it.
    return countInWorker({ spellings: input }, () => findSpellings(input), (found) => setPairs(found ?? []));
  }, [book, dialect]);
  const undecided = useMemo(() => {
    const decided = new Set(book?.choices.map(({ pair }) => pair));
    return pairs.filter(({ key }) => !decided.has(key)).length;
  }, [book, pairs]);

  useEffect(() => {
    leaving.current = async () => (await sheet.flush()) || window.confirm("Your last change to the style sheet isn't saved. Close it anyway?");
    return () => { leaving.current = null; };
  }, [leaving, sheet.flush]);

  const preview = useMemo(() => book && previewSheet({ dialect, ...book, hidden: sheet.hidden }), [book, dialect, sheet.hidden]);
  const ready = preview !== null && sheet.source !== null;

  /** The sheet as it is on screen now, whether or not the last tick has been saved. */
  const finished = () => sheetSections({
    title, dialect, rules: sheet.rules, preview: preview!, date: new Date(),
    words: book!.chapters.reduce((n, c) => n + c.words, 0),
  });
  const general = ready ? finished().sections[0] : null;
  const change = (next: Parameters<typeof sheet.change>[0]) => {
    setNotice("");
    sheet.change(next);
  };

  const run = async (action: () => Promise<void>, done: string, problem: string) => {
    setBusy(true);
    setError(null);
    setNotice("");
    try {
      await action();
      setNotice(done);
    } catch {
      setError(problem);
    } finally {
      setBusy(false);
    }
  };
  const save = (format: "docx" | "md") => run(async () => {
    exportStyleSheet(title, finished(), format);
  }, "Style sheet downloaded.", "The style sheet didn't save. Try again.");
  const copy = () => run(async () => {
    const { text, html } = sheetClipboard(finished(), runHtml);
    await copyRich(text, html);
  }, "Copied.", "The style sheet didn't copy. Save it as a file instead.");

  const tick = (on: boolean, id: string, alias?: string) => change({ hidden: withTick(sheet.hidden, on, id, alias) });

  return (
    <div className="style-sheet">
      <h2 id="export-title" ref={heading} tabIndex={-1}>Style sheet for “{title}”</h2>
      <p className="export-note">
        For a copy editor. It's made from the book each time. Untick a name to leave it out. Notes, Born, relationships
        and pictures from the Story Guide are never in it.
      </p>

      {failed && <p className="export-error" role="alert">The book couldn't be read. Close the style sheet and open it again.</p>}
      {!failed && !ready && <p className="export-note" role="status">Reading the book…</p>}
      {ready && <>
        {!online && <p className="export-note" role="status">Offline: made from what this device has. Changing rules or ticks needs a connection.</p>}
        {sheet.source === "none" && (
          <p className="export-error" role="alert">
            Your rules and the names you've left out couldn't be loaded, so every name is ticked. Check the sheet before you send it.
          </p>
        )}
        {sheet.source === "device" && online && (
          <p className="export-note" role="status">These are the rules and ticks this device last had. They can't be changed until the latest ones load.</p>
        )}
        {online && sheet.source !== "server" && (
          <p className="export-note">{sheet.loadError} <button type="button" className="btn btn-quiet" onClick={sheet.retry}>Try again</button></p>
        )}
        {book!.missing.map((m) => <p key={m} className="export-error" role="alert">{m}</p>)}

        {general && (
          <section className="style-sheet-words" aria-labelledby="style-sheet-general">
            <h3 id="style-sheet-general">{general.title}</h3>
            {general.lines.map(([label, value]) => <p key={label.text}>{label.text}{value.text}</p>)}
          </section>
        )}
        {preview.names.map((section) => (
          <fieldset key={section.title} className="style-sheet-names" disabled={!sheet.editable}>
            <legend>{section.title}</legend>
            <ul>{section.rows.map((row) => <NameRow key={row.id} row={row} onTick={tick} />)}</ul>
          </fieldset>
        ))}
        {preview.names.length === 0 && !book!.missing.length && (
          <p className="export-note">No names yet. People, places and things in the Story Guide are listed here once the book mentions them.</p>
        )}
        {preview.unmentioned > 0 && (
          <p className="export-note">
            {preview.unmentioned === 1 ? "1 Story Guide entry isn't" : `${preview.unmentioned} Story Guide entries aren't`} mentioned in the book, so{" "}
            {preview.unmentioned === 1 ? "it's" : "they're"} left out.
          </p>
        )}

        {preview.spellings.length > 0 && (
          <section className="style-sheet-words" aria-labelledby="style-sheet-spellings">
            <h3 id="style-sheet-spellings">Spellings</h3>
            <ul>{preview.spellings.map((s) => <li key={spellingLine(s)}>{spellingLine(s)}</li>)}</ul>
          </section>
        )}
        {undecided > 0 && (
          <p className="export-note">
            {undecided === 1 ? "1 word is" : `${undecided.toLocaleString()} words are`} spelled two ways.{" "}
            <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => onDecide({ book: book!.compare!.book, pairs })}>
              {undecided === 1 ? "Decide it" : "Decide them"}
            </button>
          </p>
        )}

        {preview.words.length > 0 && (
          <section className="style-sheet-words" aria-labelledby="style-sheet-words">
            <h3 id="style-sheet-words">Other words</h3>
            <p>{preview.words.join(", ")}</p>
          </section>
        )}

        <label className="export-author style-sheet-rules">
          <span className="style-sheet-heading">Rules</span>
          <textarea
            rows={5}
            value={sheet.rules}
            maxLength={MAX_STYLE_RULES_CHARS}
            readOnly={!sheet.editable}
            placeholder="Numbers up to a hundred in words. Thoughts in italics. No comma before *too*."
            onChange={(e) => change({ rules: e.target.value })}
          />
        </label>
        {sheet.saveError && <p className="export-error" role="alert">{sheet.saveError}</p>}
      </>}

      {error && <p className="export-error" role="alert">{error}</p>}
      <p className="export-note style-sheet-status" role="status">{sheet.saving ? "Saving your changes…" : notice}</p>
      <div className="export-actions">
        <button type="button" className="btn btn-quiet" disabled={busy} onClick={onBack}>Back to Export</button>
        <button type="button" className="btn" disabled={!ready || busy} onClick={() => void copy()}>Copy</button>
        <button type="button" className="btn" disabled={!ready || busy} onClick={() => void save("md")}>Save as Markdown</button>
        <button type="button" className="btn btn-lamp" disabled={!ready || busy} onClick={() => void save("docx")}>Save as Word</button>
      </div>
    </div>
  );
}

function NameRow({ row, onTick }: { row: SheetRow; onTick: (on: boolean, id: string, alias?: string) => void }) {
  return (
    <li className={row.shown ? undefined : "is-out"}>
      <label className="style-sheet-name">
        <input type="checkbox" checked={row.shown} onChange={(e) => onTick(e.target.checked, row.id)} />
        <strong>{row.name}</strong>
      </label>
      {row.others.length > 0 && (
        <span className="style-sheet-others" role="group" aria-label={`Other names for ${row.name}`}>
          also{" "}
          {row.others.map((o) => (
            <label key={o.name} className={o.shown ? undefined : "is-out"}>
              <input type="checkbox" checked={o.shown && row.shown} disabled={!row.shown} onChange={(e) => onTick(e.target.checked, row.id, o.name)} />
              {o.name}
            </label>
          ))}
        </span>
      )}
      {row.shown && row.first !== undefined && <span className="style-sheet-first">First in “{row.first}”</span>}
    </li>
  );
}

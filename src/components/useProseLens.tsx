import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { EditorSelection, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { isDictionaryWord } from "../../shared/grammarLists";
import { lensWord } from "../../shared/lensWords";
import { isIgnoringLens } from "../../shared/proseIgnored";
import { bibleWords } from "../../shared/wikilinks";
import type { GuideEntry } from "../../shared/types";
import { grammarLists, onGrammarListsChange } from "../grammarLists";
import { changeLensWords, fetchLensWords, savedLensWords } from "../lensWords";
import { changeProseIgnored, fetchProseIgnored, savedProseIgnored } from "../proseIgnored";
import { lensField, showFinding, stepFinding, type LensConfig, type LensState } from "../proseLensEditor";
import { lensById, type LensId } from "../proseLens";
import { ownEntryFor } from "../proseLens/ownWords";
import type { Lens, LensOptions } from "../proseLens/types";
import { readLensOptions, saveLensOptions } from "../proseLensSettings";
import { LensWords } from "./LensWords";
import { ReviewBar, type ReviewAction } from "./ReviewBar";

interface Options {
  view: RefObject<EditorView | null>;
  /** The lens to show, or null while there is none or it's out of the way (Focus mode, writing on a phone). */
  lens: LensId | null;
  /** The Story Guide entries links can reach. Their names aren't marked. */
  entries: GuideEntry[];
  /** Turn the lens off. */
  onOff: () => void;
  /** Reading: closing the bar doesn't focus the text. */
  readOnly: boolean;
  projectId: string;
  /** Ignoring a word, marking it again and changing My words need a connection. */
  offline: boolean;
}

export interface ProseLensParts {
  /** For the editor's lens compartment. */
  config: LensConfig | null;
  /** Always in the editor. Built once. */
  extensions: Extension[];
  bar: ReactNode;
}

const NONE: string[] = [];

/** What the bar shows of the lens: how many stops there are, and which is current. */
export function lensPlace(state: LensState | null): { count: number; current: number | null; note: string } {
  const stops = state?.findings.filter((f) => f.stop) ?? [];
  const index = state?.current ? stops.indexOf(state.current) : -1;
  return { count: stops.length, current: index < 0 ? null : index, note: index < 0 ? "" : stops[index].note };
}

/** What the lens says of its marks before one is chosen, if it doesn't leave that to the bar. */
const tallyOf = (lens: Lens | null, state: LensState, count: number) => lens?.tally?.(count, state.findings);

/** Everything the bar shows of the marks. The tally may count some that aren't stops. */
const placeKey = (lens: Lens | null, state: LensState | null) => {
  if (!state) return "";
  const place = lensPlace(state);
  return JSON.stringify([place, tallyOf(lens, state, place.count)]);
};

/** The prose lens: its settings for the editor, and its bar at the foot of the page. */
export function useProseLens({ view, lens: id, entries, onOff, readOnly, projectId, offline }: Options): ProseLensParts {
  const [options, setOptions] = useState<LensOptions>(readLensOptions);
  const [, redraw] = useState(0);
  /** What the bar last drew, so it is drawn again only when that changes. */
  const drawn = useRef("");
  const lens = lensById(id);
  const lensNow = useRef(lens);
  lensNow.current = lens;
  const ignoringLens = isIgnoringLens(id) ? id : null;
  const [ignoredLists, setIgnoredLists] = useState(() => savedProseIgnored(projectId));
  const ignored = ignoringLens ? ignoredLists[ignoringLens] : NONE;
  const [dictionary, setDictionary] = useState(() => grammarLists(projectId).words);
  const [error, setError] = useState("");
  /** My words, or null while it hasn't been read on this device. */
  const [own, setOwn] = useState(savedLensWords);
  const [ownFailed, setOwnFailed] = useState(false);
  const marksOwn = lens?.ownList === "marks";
  const marked = (marksOwn && own) || NONE;
  const config = useMemo(() => {
    if (!lens) return null;
    const names = bibleWords(entries);
    if (lens.skipsDictionary) for (const word of dictionary) names.add(word.toLowerCase().replace(/’/g, "'"));
    return { lens, options, names, ignored: new Set(ignored), own: marked };
  }, [lens, options, entries, dictionary, ignored, marked]);
  useEffect(() => setError(""), [id]);
  useEffect(() => onGrammarListsChange((changed) => {
    if (changed === projectId) setDictionary(grammarLists(projectId).words);
  }), [projectId]);
  // Words ignored on another device.
  useEffect(() => {
    if (!ignoringLens || offline) return;
    let current = true;
    void fetchProseIgnored(projectId).then((lists) => {
      if (current && lists) setIgnoredLists(lists);
    });
    return () => { current = false; };
  }, [projectId, ignoringLens, offline]);
  // Read before it's first asked for too, so the lens works offline from then on.
  const readOwn = Boolean(lens?.ownList) || own === null;
  useEffect(() => {
    if (!readOwn || offline) return;
    let current = true;
    void fetchLensWords().then((words) => {
      if (!current) return;
      if (words) setOwn(words);
      setOwnFailed(!words);
    });
    return () => { current = false; };
  }, [readOwn, id, offline]);

  const bar = useRef<HTMLDivElement>(null);
  /** A word was just ignored: its button is about to go, so focus moves on when the marks change. */
  const moveOn = useRef(false);
  const changing = useRef(false);
  // Choosing My words with nothing on it opens Options, where a word can be added, once the bar is there.
  const openOptions = useRef(false);
  const before = useRef(id);
  useEffect(() => {
    if (before.current !== id) openOptions.current = marksOwn;
    before.current = id;
    if (!openOptions.current || own === null) return;
    const menu = bar.current?.querySelector<HTMLDetailsElement>(".review-bar-options");
    if (own.length === 0 && !menu) return;
    openOptions.current = false;
    if (own.length === 0) menu!.open = true;
  });

  const [extensions] = useState<Extension[]>(() => [
    EditorView.updateListener.of((u) => {
      // Moving the marks along with each keystroke changes nothing in the bar.
      if (placeKey(lensNow.current, u.state.field(lensField, false) ?? null) !== drawn.current) redraw((n) => n + 1);
      const after = u.state.field(lensField, false);
      if (!moveOn.current || after?.findings === u.startState.field(lensField, false)?.findings) return;
      moveOn.current = false;
      if (!bar.current?.contains(document.activeElement)) return;
      const next = after?.findings.some((f) => f.stop) ? ".review-bar-next" : ".review-bar-close";
      bar.current.querySelector<HTMLElement>(next)?.focus();
    }),
  ]);

  const change = (update: Partial<LensOptions>) => {
    const next = { ...options, ...update };
    saveLensOptions(next);
    setOptions(next);
  };
  const setIgnored = async (word: string, ignore: boolean) => {
    if (!ignoringLens || changing.current) return;
    changing.current = true;
    setError("");
    try {
      const lists = await changeProseIgnored(projectId, ignoringLens, word, ignore, offline);
      if (ignore) moveOn.current = true;
      // Its Mark again button is about to go.
      else if (bar.current?.contains(document.activeElement)) {
        // So is Options, when this was the last thing in it.
        const stays = lens?.options.length || lists[ignoringLens].length;
        const next = bar.current.querySelector<HTMLElement>(stays ? ".review-bar-options summary" : ".review-bar-next:enabled");
        (next ?? bar.current.querySelector<HTMLElement>(".review-bar-close"))?.focus();
      }
      setIgnoredLists(lists);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      changing.current = false;
    }
  };
  const changeOwn = async (word: string, add: boolean): Promise<boolean> => {
    if (changing.current) return false;
    changing.current = true;
    setError("");
    try {
      const words = await changeLensWords(word, add, offline);
      // In Echoes, the button that added it is about to go.
      if (!marksOwn && bar.current?.contains(document.activeElement)) bar.current.querySelector<HTMLElement>(".review-bar-next")?.focus();
      setOwn(words);
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      changing.current = false;
    }
  };
  const step = (by: 1 | -1) => {
    setError("");
    const v = view.current;
    const state = v?.state.field(lensField, false);
    const next = v && state && stepFinding(state, v.state.selection.main, by);
    if (!next) return;
    // Selected, so Add note goes on it.
    v.dispatch({
      selection: EditorSelection.range(next.from, next.to),
      effects: [showFinding.of(next), EditorView.scrollIntoView(next.from, { y: "center" })],
    });
  };

  const state = view.current?.state.field(lensField, false) ?? null;
  drawn.current = placeKey(lens, state);
  const { count, current, note } = lensPlace(state);
  const word = current === null ? undefined : state?.current?.word;
  const actions: ReviewAction[] = [];
  if (ignoringLens && isDictionaryWord(word)) actions.push({ name: "Ignore", quiet: true, run: () => void setIgnored(word, true) });
  const addable = lens?.ownList === "adds" ? lensWord(word) : null;
  const alreadyOwn = addable !== null && ownEntryFor(addable, own ?? NONE) !== undefined;
  if (addable !== null && !alreadyOwn) actions.push({ name: "Add to My words", quiet: true, run: () => void changeOwn(addable, true) });
  const empty = !marksOwn ? lens?.none ?? "None in this chapter."
    : own === null ? (offline || ownFailed ? "My words couldn't be read. Check your connection, then choose the lens again." : "")
    : own.length === 0 ? "Add a word or phrase you use too much."
    : "None in this chapter.";
  const element = lens && state && (
    <ReviewBar
      bar={bar}
      error={error}
      actions={actions}
      label={lens.label}
      current={current}
      count={count}
      tally={tallyOf(lens, state, count)}
      empty={empty}
      options={(lens.options.length > 0 || ignored.length > 0) && (
        <>
          {lens.options.includes("skipDialogue") && (
            <label>
              <input type="checkbox" checked={options.skipDialogue} onChange={(e) => change({ skipDialogue: e.target.checked })} />
              <span>Skip dialogue</span>
            </label>
          )}
          {lens.options.includes("echoDistance") && (
            <label>
              <span>Distance</span>
              <select
                className="theme-picker"
                value={options.echoDistance}
                onChange={(e) => change({ echoDistance: Number(e.target.value) as LensOptions["echoDistance"] })}
              >
                <option value={30}>Near (30 words)</option>
                <option value={75}>Medium (75 words)</option>
                <option value={150}>Far (150 words)</option>
              </select>
            </label>
          )}
          {marksOwn && <LensWords words={own} onChange={changeOwn} onError={setError} />}
          {ignored.length > 0 && (
            <section className="lens-ignored" aria-label="Ignored in this novel">
              <h3>Ignored in this novel</h3>
              <ul>
                {ignored.map((w) => (
                  <li key={w}>
                    <span>{w}</span>
                    <button className="btn btn-quiet" aria-label={`Mark again: ${w}`} onClick={() => void setIgnored(w, false)}>Mark again</button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
      onPrevious={() => step(-1)}
      onNext={() => step(1)}
      onClose={() => {
        onOff();
        if (!readOnly) view.current?.focus();
      }}
    >
      {note}{alreadyOwn && ". It's in My words."}
    </ReviewBar>
  );
  return { config, extensions, bar: element };
}

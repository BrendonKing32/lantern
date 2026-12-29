// Grammar and spelling checks in the editor, powered by Harper
// (https://writewithharper.com). Harper runs entirely on this device in a web
// worker, so chapter text never leaves the browser for these checks.
//
// The WebAssembly binary is large (~20 MB, 8.5 MB compressed), so it's kept out
// of the main bundle and fetched only for a writer with grammar checking on:
// early, once the browser is idle after a novel opens (preloadGrammar), or else
// the first time a chapter is checked. The service worker keeps a copy after
// the first download.

import { forceLinting, linter, type Action, type Diagnostic } from "@codemirror/lint";
import { StateEffect } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { Lint, WorkerLinter } from "harper.js";
import { bibleWords, findLinks, overlapsLink } from "../shared/wikilinks";
import type { GuideEntry, Dialect as GrammarDialect } from "../shared/types";
import { dialogueRanges, inRanges } from "../shared/dialogue";
import { checkerStarted, checkerStatus, currentProblem } from "./grammarBar";
import { addDictionaryWord, addIgnoredProblem, grammarLists } from "./grammarLists";
import { whenIdle } from "./warm";

const ENABLED_KEY = "lantern-grammar";

/** Harper rules that don't suit fiction. */
const RULES_OFF = [
  "UseTitleCase", // chapter headings needn't be in title case
  "LongSentences", // a long sentence is often the point
  "UnclosedQuotes", // each paragraph of a long speech opens a quote it doesn't close
];

/**
 * Rules about informal words that characters may well say: “gonna”, “ok”, “yeah”.
 * Inside dialogue they're skipped even though Harper files some under spelling.
 */
const INFORMAL_SPEECH = new Set(["Gonna", "Gotta", "Wanna", "OkToOkay", "YeaToYeah", "YehToYeah", "ExpandBecause"]);

/** Most suggestions offered for one problem. */
const MAX_SUGGESTIONS = 3;

/** How long after the last keystroke the chapter is checked. Harper only rereads what changed, so this is most of the wait. */
const CHECK_DELAY = 300;

/** Whether grammar checking is on for this device. On unless turned off. */
export function grammarEnabled(): boolean {
  try {
    return localStorage.getItem(ENABLED_KEY) !== "off";
  } catch {
    return true;
  }
}

export function setGrammarEnabled(on: boolean) {
  try {
    localStorage.setItem(ENABLED_KEY, on ? "on" : "off");
  } catch {
    // Not remembered, but still applies until the page closes.
  }
}

/** What the linter has been set up with. */
interface Applied {
  dialect: GrammarDialect;
  /** The novel whose dictionary and ignored problems are loaded, if any. */
  projectId: string | null;
  words: Set<string>;
  ignored: Set<string>;
}

interface Harper {
  linter: WorkerLinter;
  harperDialect: (d: GrammarDialect) => number;
  /** What the linter was last set up with, or is being set up with. */
  applied: Promise<Applied>;
}

let harper: Promise<Harper> | null = null;

/** Switches rules off. Harper resets them, and drops added words and ignored problems, when its dialect changes. */
async function configure(h: WorkerLinter) {
  const config = await h.getLintConfig();
  for (const rule of RULES_OFF) if (rule in config) config[rule] = false;
  await h.setLintConfig(config);
}

/** Brings the linter to the novel's dialect, dictionary and ignored problems. */
async function apply(h: Harper, have: Applied, dialect: GrammarDialect, projectId: string): Promise<Applied> {
  let next = have;
  if (next.dialect !== dialect) {
    await h.linter.setDialect(h.harperDialect(dialect));
    await configure(h.linter);
    next = { dialect, projectId: null, words: new Set(), ignored: new Set() };
  }
  if (next.projectId !== projectId) {
    // Another novel's words and ignored problems don't belong in this one.
    if (next.words.size) await h.linter.clearWords();
    if (next.ignored.size) await h.linter.clearIgnoredLints();
    next = { dialect, projectId, words: new Set(), ignored: new Set() };
  }
  // Lists only grow, so loading what's new is enough.
  const lists = grammarLists(projectId);
  const words = lists.words.filter((w) => !next.words.has(w));
  const ignored = lists.ignored.filter((x) => !next.ignored.has(x));
  if (words.length) await h.linter.importWords(words);
  for (const hash of ignored) await h.linter.ignoreLintHash(BigInt(hash));
  return {
    dialect,
    projectId,
    words: new Set([...next.words, ...words]),
    ignored: new Set([...next.ignored, ...ignored]),
  };
}

/** The linter, set up for the novel's dialect and lists. */
async function readyHarper(dialect: GrammarDialect, projectId: string): Promise<WorkerLinter> {
  const h = await loadHarper();
  // Chained, so two checks never set the linter up at the same time.
  h.applied = h.applied.then((have) => apply(h, have, dialect, projectId));
  try {
    await h.applied;
  } catch (e) {
    harper = null; // start afresh on the next check
    throw e;
  }
  return h.linter;
}

/** The shared Harper instance, started on first use. */
function loadHarper(): Promise<Harper> {
  harper ??= (async () => {
    const [{ WorkerLinter, Dialect, createBinaryModuleFromUrl }, { binary: bundled }] = await Promise.all([
      import("harper.js"),
      import("harper.js/binary"),
    ]);
    // Both this page and the linter's worker load the binary. Loading it here
    // first lets the worker take it from the cache instead of downloading the
    // same 20 MB at the same moment. A fresh module each attempt, so a failed
    // download isn't remembered.
    const binary = createBinaryModuleFromUrl(String(bundled.url), "full");
    await binary.setup();
    const harperDialect = (d: GrammarDialect) => (d === "british" ? Dialect.British : Dialect.American);
    const start: GrammarDialect = "american";
    const linter = new WorkerLinter({ binary, dialect: harperDialect(start) });
    await linter.setup();
    await configure(linter);
    const applied: Applied = { dialect: start, projectId: null, words: new Set(), ignored: new Set() };
    return { linter, harperDialect, applied: Promise.resolve(applied) };
  })();
  // A failed download can be retried on the next check.
  harper.catch(() => {
    harper = null;
  });
  return harper;
}

/** What the browser says about the connection (the Network Information API, where there is one). */
export interface ConnectionInfo {
  saveData?: boolean;
  type?: string;
  effectiveType?: string;
}

/**
 * Whether the connection is one to spare: Save-Data is on, it's a mobile data connection (often
 * metered), or it's very slow. Browsers without the Network Information API say nothing, so false.
 */
export function sparingData(connection: ConnectionInfo | undefined): boolean {
  if (!connection) return false;
  return Boolean(connection.saveData) || connection.type === "cellular" || connection.effectiveType === "slow-2g" || connection.effectiveType === "2g";
}

export interface PreloadOptions {
  enabled?: () => boolean;
  connection?: ConnectionInfo;
  idle?: () => Promise<void>;
  load?: () => Promise<unknown>;
}

/**
 * Starts the grammar checker once the browser is idle, so the first check doesn't wait for the
 * download. Only for a writer with grammar checking on, and not on a connection to spare: there
 * the download waits for the first check, as before. Returns a function that calls it off if it
 * hasn't started yet.
 */
export function preloadGrammar({
  enabled = grammarEnabled,
  connection = (globalThis.navigator as (Navigator & { connection?: ConnectionInfo }) | undefined)?.connection,
  idle = whenIdle,
  load = loadHarper,
}: PreloadOptions = {}): () => void {
  let cancelled = false;
  if (!enabled() || sparingData(connection)) return () => {};
  void idle().then(() => {
    // Turned off while waiting: nothing is downloaded.
    if (cancelled || !enabled()) return;
    // A failed download isn't kept (loadHarper), so the first check tries again and reports it.
    load().catch(() => {});
  });
  return () => {
    cancelled = true;
  };
}

/** Ignores the problem in this novel, wherever the same words come up in the same context. */
async function ignore(projectId: string, source: string, lint: Lint) {
  const h = await loadHarper();
  await h.applied.catch(() => {});
  const hash = await h.linter.contextHash(source, lint);
  await addIgnoredProblem(projectId, hash.toString());
}

const recheck = StateEffect.define<null>();

/** Check the chapter again now, though its text hasn't changed (new dictionary word, dialect or bible names). */
export function recheckGrammar(view: EditorView) {
  view.dispatch({ effects: recheck.of(null) });
  forceLinting(view); // skip the typing delay
}

const SPELLING = new Set(["Spelling", "Typo"]);
const STYLE = new Set(["Style", "Readability", "Enhancement", "Redundancy", "Repetition", "Formatting"]);

function category(kind: string): "spelling" | "grammar" | "style" {
  if (SPELLING.has(kind)) return "spelling";
  if (STYLE.has(kind)) return "style";
  return "grammar";
}

/**
 * Whether a problem in dialogue is worth showing. People don't speak in
 * complete, formal sentences, so only misspellings and repeated words
 * (“the the”) are flagged there, and not informal words a character might say.
 */
function checkedInDialogue(rule: string, kind: string): boolean {
  if (INFORMAL_SPEECH.has(rule)) return false;
  return category(kind) === "spelling" || kind === "Repetition";
}

/**
 * Whether a misspelling ends at the caret, so it may be a word the writer hasn't finished.
 * It's held back until the caret leaves it, or a short pause would underline half a word.
 */
export function stillTyping(problem: { from: number; to: number }, caret: { empty: boolean; head: number }, focused: boolean): boolean {
  return focused && caret.empty && caret.head === problem.to && problem.from < problem.to;
}

export interface GrammarHost {
  /** The novel being checked, whose dictionary and ignored problems apply. */
  projectId: () => string;
  /** The Story Guide entries links can reach (the novel's, then its series'), read fresh on each check. */
  entries: () => GuideEntry[];
  /** The English the novel is written in, read fresh on each check. */
  dialect: () => GrammarDialect;
}

/** A CodeMirror extension that underlines Harper's findings. The bar at the foot of the page offers the fixes. */
export function grammar(host: GrammarHost) {
  /** The last check held back a word at the caret, so check again when the caret moves on. */
  let held = false;
  return linter(
    async (view) => {
      const source = view.state.doc.toString();
      if (!source.trim()) return [];
      const projectId = host.projectId();
      let h: WorkerLinter;
      try {
        h = await readyHarper(host.dialect(), projectId);
      } catch (e) {
        console.warn("Lantern couldn't start the grammar checker", e);
        view.dispatch({ effects: checkerStarted.of(false) });
        return [];
      }
      if (view.state.field(checkerStatus, false) === "failed") view.dispatch({ effects: checkerStarted.of(true) });
      const byRule = await h.organizedLints(source, { language: "markdown" });
      const names = bibleWords(host.entries());
      const links = findLinks(source);
      const dialogue = dialogueRanges(source);

      const out: Diagnostic[] = [];
      held = false;
      for (const [rule, lint] of Object.entries(byRule).flatMap(([r, ls]) => ls.map((l) => [r, l] as const))) {
        const { start: from, end: to } = lint.span();
        const kind = lint.lint_kind();
        const problem = lint.get_problem_text();
        const cat = category(kind);
        // Names from the story bible, and [[links]] to it, aren't errors.
        if (cat === "spelling" && names.has(problem.toLowerCase().replace(/’/g, "'"))) continue;
        if (overlapsLink(links, from, to)) continue;
        // The problem open in the bar stays marked, even with the caret at its end.
        const open = view.state.field(currentProblem, false);
        if (cat === "spelling" && open?.from !== from && stillTyping({ from, to }, view.state.selection.main, view.hasFocus)) {
          held = true;
          continue;
        }
        if (inRanges(dialogue, from, to) && !checkedInDialogue(rule, kind)) continue;

        const actions: Action[] = lint
          .suggestions()
          .slice(0, MAX_SUGGESTIONS)
          .map((s) => {
            const text = s.get_replacement_text();
            const k = s.kind(); // 0 replace, 1 remove, 2 insert after
            return {
              name: k === 1 ? "Remove" : k === 2 ? `Add “${text}”` : text || "Remove",
              apply: (v: EditorView, f: number, t: number) => {
                v.dispatch(
                  k === 2
                    ? { changes: { from: t, insert: text } }
                    : { changes: { from: f, to: t, insert: k === 1 ? "" : text } },
                );
              },
            };
          });
        if (cat === "spelling" && /^[\p{L}'’-]+$/u.test(problem)) {
          actions.push({
            name: "Add to dictionary",
            markClass: "cm-grammar-quiet",
            apply: (v) => void addDictionaryWord(projectId, problem).then(() => recheckGrammar(v)),
          });
        }
        actions.push({
          name: "Ignore",
          markClass: "cm-grammar-quiet",
          apply: (v) =>
            void ignore(projectId, source, lint).then(
              () => recheckGrammar(v),
              (e) => console.warn("Lantern couldn't ignore that problem", e),
            ),
        });

        out.push({
          from,
          to,
          severity: cat === "style" ? "info" : "warning",
          markClass: `cm-grammar-${cat}`,
          source: lint.lint_kind_pretty(),
          message: lint.message(),
          actions,
        });
      }
      return out;
    },
    {
      delay: CHECK_DELAY,
      // Problems open in the bar, never in a popup. An empty list would still open an empty one.
      tooltipFilter: () => null as unknown as Diagnostic[],
      needsRefresh: (u) =>
        (held && (u.selectionSet || u.focusChanged)) || u.transactions.some((t) => t.effects.some((e) => e.is(recheck))),
    },
  );
}

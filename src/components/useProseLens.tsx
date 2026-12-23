import { useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { EditorSelection, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { bibleWords } from "../../shared/wikilinks";
import type { GuideEntry } from "../../shared/types";
import { lensField, showFinding, stepFinding, type LensConfig, type LensState } from "../proseLensEditor";
import { lensById, type LensId } from "../proseLens";
import type { LensOptions } from "../proseLens/types";
import { readLensOptions, saveLensOptions } from "../proseLensSettings";
import { ReviewBar } from "./ReviewBar";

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
}

export interface ProseLensParts {
  /** For the editor's lens compartment. */
  config: LensConfig | null;
  /** Always in the editor. Built once. */
  extensions: Extension[];
  bar: ReactNode;
}

/** What the bar shows of the lens: how many stops there are, and which is current. */
export function lensPlace(state: LensState | null): { count: number; current: number | null; note: string } {
  const stops = state?.findings.filter((f) => f.stop) ?? [];
  const index = state?.current ? stops.indexOf(state.current) : -1;
  return { count: stops.length, current: index < 0 ? null : index, note: index < 0 ? "" : stops[index].note };
}

const placeKey = (state: LensState | null) => (state ? JSON.stringify(lensPlace(state)) : "");

/** The prose lens: its settings for the editor, and its bar at the foot of the page. */
export function useProseLens({ view, lens: id, entries, onOff, readOnly }: Options): ProseLensParts {
  const [options, setOptions] = useState<LensOptions>(readLensOptions);
  const [, redraw] = useState(0);
  /** What the bar last drew, so it is drawn again only when that changes. */
  const drawn = useRef("");
  const lens = lensById(id);
  const config = useMemo(() => (lens ? { lens, options, names: bibleWords(entries) } : null), [lens, options, entries]);

  const [extensions] = useState<Extension[]>(() => [
    EditorView.updateListener.of((u) => {
      // Moving the marks along with each keystroke changes nothing in the bar.
      if (placeKey(u.state.field(lensField, false) ?? null) !== drawn.current) redraw((n) => n + 1);
    }),
  ]);

  const change = (update: Partial<LensOptions>) => {
    const next = { ...options, ...update };
    saveLensOptions(next);
    setOptions(next);
  };
  const step = (by: 1 | -1) => {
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
  drawn.current = placeKey(state);
  const { count, current, note } = lensPlace(state);
  const bar = lens && state && (
    <ReviewBar
      label={lens.label}
      current={current}
      count={count}
      tally={lens.tally?.(count)}
      empty={lens.none ?? "None in this chapter."}
      options={lens.options.length > 0 && (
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
        </>
      )}
      onPrevious={() => step(-1)}
      onNext={() => step(1)}
      onClose={() => {
        onOff();
        if (!readOnly) view.current?.focus();
      }}
    >
      {note}
    </ReviewBar>
  );
  return { config, extensions, bar };
}

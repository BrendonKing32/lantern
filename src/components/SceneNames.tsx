import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { cardNames, nameResolver } from "../../shared/sceneNames";
import type { BibleKind, GuideEntry, SceneMeta } from "../../shared/types";
import { isSeriesEntry } from "../../shared/wikilinks";
import { describeError } from "../api";
import { canBeEntry, nameAt, putName, suggestNames } from "../nameSuggestions";
import { KIND_ONE } from "./BibleView";
import { SceneAge } from "./SceneAge";

/** The Story Guide as scene cards use it. */
export interface CardGuide {
  /** The novel's entries, then its series'. */
  entries: GuideEntry[];
  index: Map<string, GuideEntry>;
  seriesTitle?: string;
  /** False until both guides are here, so a name isn't called missing too soon. */
  loaded: boolean;
  /** Make an entry in the novel's guide. Rejects with the reason when it can't. */
  onAdd: (name: string, kind: BibleKind) => Promise<void>;
  /** Show an entry beside the cards. */
  onShow: (entry: GuideEntry) => void;
}

interface FieldProps {
  label: string;
  value: string;
  maxLength: number;
  /** Several names, separated by commas. */
  many?: boolean;
  /** The kind of entry to suggest first, and to make for a name with none. */
  kind: "character" | "place";
  guide?: CardGuide;
  offline: boolean;
  onChange: (value: string) => void;
}

/** A field on a scene card that suggests names from the Story Guide. Any other name can be typed too. */
export function NameField({ label, value, maxLength, many = false, kind, guide, offline, onChange }: FieldProps) {
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [caret, setCaret] = useState(0);
  // The suggestion the arrow keys are on. None to begin with, so Enter and Tab leave a new name alone.
  const [active, setActive] = useState(-1);
  const moveCaret = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (moveCaret.current === null) return;
    input.current?.setSelectionRange(moveCaret.current, moveCaret.current);
    moveCaret.current = null;
  }, [value]);

  const suggestions = open && guide
    ? suggestNames({ entries: guide.entries, index: guide.index, value, caret, many, first: kind }) : [];
  const shown = suggestions.length > 0;
  const close = () => { setOpen(false); setActive(-1); };

  const choose = (name: string) => {
    const next = putName(value, nameAt(value, caret, many), name);
    close();
    if (next.value.length > maxLength) return;
    moveCaret.current = next.caret;
    setCaret(next.caret);
    onChange(next.value);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!guide) return;
      e.preventDefault();
      if (!shown) {
        setCaret(e.currentTarget.selectionStart ?? value.length);
        setActive(-1);
        return setOpen(true);
      }
      const step = e.key === "ArrowDown" ? 1 : -1;
      setActive((now) => now < 0 && step < 0 ? suggestions.length - 1 : (now + step + suggestions.length) % suggestions.length);
    } else if (e.key === "Escape" && shown) {
      // Only the list closes, not an entry open beside the cards.
      e.stopPropagation();
      close();
    } else if ((e.key === "Enter" || (e.key === "Tab" && !e.shiftKey)) && shown && suggestions[active]) {
      e.preventDefault();
      choose(suggestions[active].name);
    }
  };

  return (
    <div className="scene-name-field">
      <label>{label}
        <input
          ref={input}
          maxLength={maxLength}
          value={value}
          {...(guide && {
            role: "combobox", autoComplete: "off", "aria-autocomplete": "list" as const, "aria-expanded": shown,
            "aria-controls": shown ? listId : undefined,
            "aria-activedescendant": shown && active >= 0 ? `${listId}-${active}` : undefined,
          })}
          onChange={(e) => {
            const at = e.target.selectionStart ?? e.target.value.length;
            setCaret(at);
            setActive(-1);
            setOpen(nameAt(e.target.value, at, many).typed !== "");
            onChange(e.target.value);
          }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? value.length)}
          onKeyDown={onKeyDown}
          onBlur={close}
        />
      </label>
      {shown && (
        <ul className="name-suggestions" role="listbox" id={listId} aria-label={`Story Guide names for ${label}`}>
          {suggestions.map(({ entry, name }, i) => (
            // The keyboard stays in the field, which would otherwise close the list before the click.
            <li key={entry.id} id={`${listId}-${i}`} role="option" aria-selected={i === active}
              onMouseDown={(e) => e.preventDefault()} onClick={() => choose(name)}>
              <span>{name}</span>
              <span className="name-suggestion-kind">
                {KIND_ONE[entry.kind]}{isSeriesEntry(entry) ? ` · ${guide?.seriesTitle ?? "Series"}` : ""}
              </span>
            </li>
          ))}
        </ul>
      )}
      {guide?.loaded && <MissingNames value={value} many={many} kind={kind} guide={guide} offline={offline} onAdded={() => input.current?.focus()} />}
    </div>
  );
}

/** Names in a field with no entry, each with a button that makes one. */
function MissingNames({ value, many, kind, guide, offline, onAdded }: {
  value: string; many: boolean; kind: "character" | "place"; guide: CardGuide; offline: boolean; onAdded: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ name: string; text: string } | null>(null);
  const [added, setAdded] = useState<string | null>(null);
  const resolve = nameResolver(guide.index);
  const names = many ? cardNames({ pov: "", location: "", characters: value }).characters : [value.trim()];
  const missing = names.filter((name) => name && canBeEntry(name) && !resolve(name).entry);

  const add = async (name: string) => {
    setBusy(true);
    setError(null);
    try {
      await guide.onAdd(name, kind);
      setAdded(name);
      onAdded();
    } catch (e) {
      setError({ name, text: describeError(e) });
    } finally {
      setBusy(false);
    }
  };

  return <>
    {missing.length > 0 && (
      <ul className="scene-missing-names">
        {missing.map((name) => (
          <li key={name}>
            <span>{name}</span>
            <button type="button" className="btn btn-quiet" aria-label={`Add to the Story Guide: ${name}`}
              title={offline ? "Reconnect to add it" : `Add “${name}” as a ${kind}`}
              disabled={busy || offline} onClick={() => void add(name)}>Add to the Story Guide</button>
          </li>
        ))}
      </ul>
    )}
    {error && missing.includes(error.name) && <p className="scene-meta" role="alert">{error.text}</p>}
    <span className="visually-hidden" role="status">{added && `Added ${added} to the Story Guide as a ${kind}.`}</span>
  </>;
}

/** A saved card's point of view, place, time and characters. A name with an entry opens it, and a character's age follows it. */
export function CardNamesLine({ scene, guide }: { scene: SceneMeta; guide?: CardGuide }) {
  const { pov, location, characters } = cardNames(scene);
  const name = (typed: string, person = true) => {
    const entry = guide && nameResolver(guide.index)(typed).entry;
    return entry
      ? <><button type="button" className="scene-name" title={`Show ${entry.name} from the Story Guide`} onClick={() => guide.onShow(entry)}>{typed}</button>{person && <SceneAge entry={entry} scene={scene} />}</>
      : typed;
  };
  const parts = [
    pov && <span key="pov">POV: {name(pov)}</span>,
    location && <span key="location">Location: {name(location, false)}</span>,
    scene.story_time && <span key="when">{scene.story_time}</span>,
    characters.length > 0 && (
      <span key="characters">Characters: {characters.map((typed, i) => <span key={typed}>{i > 0 && ", "}{name(typed)}</span>)}</span>
    ),
  ].filter(Boolean);
  if (!parts.length) return null;
  return <p className="scene-meta">{parts.map((part, i) => [i > 0 && " · ", part])}</p>;
}

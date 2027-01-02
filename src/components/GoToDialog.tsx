import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { goToResults, recentPlaces, type Place } from "../goTo";
import { useModalDialog } from "../modalDialog";
import type { GoTo } from "./useGoToBox";

interface Props {
  goTo: GoTo;
  /** Look for what was typed in **Search**, in a novel. */
  onSearch?: (text: string) => void;
}

/** What the box says under its results, for a screen reader to hear as they change. */
export function goToStatus({ hint, typed, shown, found, loading, missing }: { hint: string; typed: boolean; shown: number; found: number; loading: boolean; missing: boolean }): string {
  const without = missing ? " Scene cards and threads aren't all on this device. Reconnect to find them." : "";
  if (!typed) return (shown ? "Places you went to lately." : `Type part of a name: ${hint}.`) + without;
  if (!found) return loading ? "Looking…" : `Nothing has that name.${without}`;
  return `${found > shown ? `${shown} of ${found.toLocaleString()} places` : `${found} ${found === 1 ? "place" : "places"}`}.${without}`;
}

/** **Go to**: type part of a name and press Enter. */
export function GoToDialog({ goTo, onSearch }: Props) {
  const { index, novels, hint, loading, missing, current, recent, close, choose } = goTo;
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const id = useId();
  const onClose = useModalDialog(dialog, close);
  // Closed before it leaves the page, so the browser gives the keyboard back to what had it.
  useLayoutEffect(() => {
    const box = dialog.current;
    return () => box?.close();
  }, []);

  const [text, setText] = useState("");
  const typed = text.trim();
  const { results, found } = useMemo(
    () => typed ? goToResults(index, typed, novels) : { results: recentPlaces([...index, ...novels], recent, current), found: 0 },
    // What's recent and open stays the same while the box is up.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [index, novels, typed],
  );
  // The result the arrows are on, by its key: cards that arrive late don't move it.
  const [chosen, setChosen] = useState<string | null>(null);
  const active = Math.max(0, results.findIndex(({ place }) => place.key === chosen));
  const offerSearch = Boolean(onSearch && typed) && !results.length && !loading;
  const options = offerSearch ? 1 : results.length;
  const optionId = (i: number) => `${id}-${i}`;
  useEffect(() => {
    list.current?.children[active]?.scrollIntoView({ block: "nearest" });
  }, [active, results]);

  // The box closes first, so the keyboard is back on the page before the place takes it, and a
  // question about unsaved edits isn't asked over it.
  const go = (place: Place) => { dialog.current?.close(); choose(place); };
  const search = () => { dialog.current?.close(); close(); onSearch?.(typed); };

  const onKeyDown = (e: KeyboardEvent) => {
    // Nothing behind the box acts on these, such as Escape leaving Focus mode.
    e.stopPropagation();
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Escape") {
      e.preventDefault();
      dialog.current?.close();
    } else if (e.target instanceof HTMLInputElement) {
      if (e.key === "Enter") {
        e.preventDefault();
        if (offerSearch) search();
        else if (results[active]) go(results[active].place);
      } else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && results.length) {
        e.preventDefault();
        const by = e.key === "ArrowDown" ? 1 : -1;
        setChosen(results[(active + by + results.length) % results.length].place.key);
      }
    }
  };

  return (
    <dialog ref={dialog} className="share-dialog go-to" aria-label="Go to" onClose={onClose} onKeyDown={onKeyDown}>
      <div className="go-to-head">
        <input
          type="text"
          role="combobox"
          aria-label="Go to"
          aria-autocomplete="list"
          aria-expanded={options > 0}
          aria-controls={`${id}-list`}
          aria-activedescendant={options ? optionId(active) : undefined}
          aria-describedby={`${id}-status`}
          placeholder="Go to…"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          enterKeyHint="go"
          value={text}
          onChange={(e) => { setText(e.target.value); setChosen(null); }}
        />
        <button type="button" className="btn btn-quiet" onClick={() => dialog.current?.close()}>Close</button>
      </div>
      {/* Pressing on a result leaves the keyboard in the field. */}
      <ul ref={list} id={`${id}-list`} className="go-to-results" role="listbox" aria-label="Places" onMouseDown={(e) => e.preventDefault()}>
        {offerSearch ? (
          <li id={optionId(0)} role="option" aria-selected="true" onClick={search}>
            <span className="go-to-name">Search the book for “{typed}”</span>
          </li>
        ) : results.map(({ place, also }, i) => (
          <li key={place.key} id={optionId(i)} role="option" aria-selected={i === active} onClick={() => go(place)}>
            <span className="go-to-name">{place.name}{also && `, also ${also}`}</span>{" "}
            <span className="go-to-detail">{place.detail}</span>
          </li>
        ))}
      </ul>
      <p id={`${id}-status`} className="go-to-status" role="status">
        {goToStatus({ hint, typed: Boolean(typed), shown: results.length, found, loading, missing })}
      </p>
    </dialog>
  );
}

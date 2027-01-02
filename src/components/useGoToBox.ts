import { useEffect, useRef, useState } from "react";
import { isGoToShortcut, withRecent, type GoToIndex, type Place } from "../goTo";

// The **Go to** box itself, the same on the shelf and in a novel: its shortcut, when it may open,
// and the places chosen lately. What it finds is in useShelfGoTo.ts and useGoTo.ts.

const recentKey = (page: string) => `lantern:go-to:${page}`;

/** The last places chosen on this page, newest first, kept for this tab. */
function recentChosen(page: string): string[] {
  try {
    const kept: unknown = JSON.parse(sessionStorage.getItem(recentKey(page)) ?? "[]");
    return Array.isArray(kept) ? kept.filter((key) => typeof key === "string") : [];
  } catch {
    return [];
  }
}

function rememberChosen(page: string, place: Place) {
  try {
    sessionStorage.setItem(recentKey(page), JSON.stringify(withRecent(recentChosen(page), place.key)));
  } catch {
    /* only a convenience */
  }
}

interface Inputs {
  /** Whose last places to keep: a novel's id, or the shelf. */
  page: string;
  /** Whether the page has opened. */
  ready: boolean;
  /** Go there. False if the writer chose to stay with unsaved edits. */
  onGo: (place: Place) => boolean;
  /** Clears the way before the box opens, such as the chapter drawer. */
  onOpen?: () => void;
}

export function useGoToBox({ page, ready, onGo, onOpen }: Inputs) {
  const [open, setOpen] = useState(false);
  const show = () => {
    if (!ready || document.querySelector("dialog[open]")) return;
    // Chosen from a menu that has closed: closing the box gives the keyboard back to the menu's button.
    document.activeElement?.closest("details.desk-more")?.querySelector("summary")?.focus();
    onOpen?.();
    setOpen(true);
  };
  const showRef = useRef(show);
  showRef.current = show;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isGoToShortcut(e)) return;
      // Before the editor sees it: CodeMirror has a Go to line of its own on these keys.
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) showRef.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  return {
    open,
    show,
    close: () => setOpen(false),
    recent: open ? recentChosen(page) : [],
    choose: (place: Place) => {
      setOpen(false);
      if (onGo(place)) rememberChosen(page, place);
    },
  };
}

export interface GoTo extends ReturnType<typeof useGoToBox> {
  index: GoToIndex;
  /** Other novels, listed under what's in this one. */
  novels: GoToIndex;
  /** What there is to find, for the line under an empty field. */
  hint: string;
  /** Some lists are still on their way, so a name that isn't found yet may be. */
  loading: boolean;
  /** Cards or threads can't be had: no connection, and no copy on this device. */
  missing: boolean;
  /** The keys of the places open now. */
  current: string[];
}

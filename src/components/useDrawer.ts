import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

/** Where the chapter list is a drawer over the desk. Keep in step with .sidebar in styles.css. */
const DRAWER = "(max-width: 1024px)";

/** Whether the chapter list is hidden on wide screens. Kept per device. */
const HIDDEN_KEY = "lantern:chapters:hidden";

function hiddenRemembered(): boolean {
  try {
    return localStorage.getItem(HIDDEN_KEY) === "on";
  } catch {
    return false;
  }
}

function rememberHidden(on: boolean): void {
  try {
    localStorage.setItem(HIDDEN_KEY, on ? "on" : "off");
  } catch {
    // Storage can be unavailable (private windows); the choice just isn't kept.
  }
}

/** Ctrl+Alt+S (⌘⌥S on a Mac) hides or shows the chapters, alongside Lantern's other Ctrl+Alt shortcuts. */
export function isChaptersShortcut(e: Pick<KeyboardEvent, "code" | "key" | "altKey" | "shiftKey" | "metaKey" | "ctrlKey">): boolean {
  // On a Mac, Option changes e.key (⌥S types “ß”), so match the physical key too.
  const isS = e.code === "KeyS" || e.key.toLowerCase() === "s";
  return isS && e.altKey && !e.shiftKey && (e.metaKey || e.ctrlKey);
}

/**
 * The chapter list. On wide screens it sits beside the desk until the writer hides it.
 *
 * The chapter drawer on tablets and phones: focus moves in when it opens, Tab stays inside, and
 * closing it gives focus back to **Chapters**.
 */
export function useDrawer() {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const sidebarRef = useRef<HTMLElement>(null);
  const drawerToggleRef = useRef<HTMLButtonElement>(null);
  const drawerCloseRef = useRef<HTMLButtonElement>(null);
  const [chaptersHidden, setChaptersHidden] = useState(hiddenRemembered);
  const hideRef = useRef<HTMLButtonElement>(null);
  const changeHidden = useCallback((hidden: boolean) => {
    // From the page, the shortcut leaves the caret where it is. Otherwise focus would go with the button or list.
    const active = document.activeElement;
    const losesFocus = hidden ? sidebarRef.current?.contains(active) : active === drawerToggleRef.current;
    // Commit first: the button that takes focus only shows once the list has changed.
    flushSync(() => setChaptersHidden(hidden));
    rememberHidden(hidden);
    if (losesFocus) (hidden ? drawerToggleRef : hideRef).current?.focus();
  }, []);
  const hideChapters = useCallback(() => changeHidden(true), [changeHidden]);
  /** **Chapters** in the desk bar: opens the drawer, or on wide screens brings the list back. */
  const openChapters = useCallback(() => {
    if (window.matchMedia(DRAWER).matches) setDrawerOpen(true);
    else changeHidden(false);
  }, [changeHidden]);
  const closeDrawer = useCallback(() => {
    // Commit first so the desk is no longer inert when focus returns to it.
    flushSync(() => setDrawerOpen(false));
    if (window.matchMedia(DRAWER).matches) drawerToggleRef.current?.focus();
  }, []);

  /** The keyboard shortcut: hides or shows the list, or opens or closes the drawer. */
  const toggleChapters = useCallback(() => {
    if (!window.matchMedia(DRAWER).matches) changeHidden(!chaptersHidden);
    else if (drawerOpen) closeDrawer();
    else setDrawerOpen(true);
  }, [changeHidden, chaptersHidden, closeDrawer, drawerOpen]);

  useEffect(() => {
    const mobile = window.matchMedia(DRAWER);
    const onChange = () => {
      if (!mobile.matches) setDrawerOpen(false);
    };
    mobile.addEventListener("change", onChange);
    return () => mobile.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    if (!drawerOpen || !window.matchMedia(DRAWER).matches) return;
    drawerCloseRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Tab") {
        const focusable = Array.from(sidebarRef.current?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), select:not([disabled]), a[href], summary, [tabindex]:not([tabindex="-1"])',
        ) ?? []).filter((element) => element.getClientRects().length > 0
          // What's in a closed section, such as Recently deleted, has a box but can't take focus.
          && (element.checkVisibility?.() ?? true));
        if (!focusable.length) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [drawerOpen]);

  useEffect(() => {
    if (!drawerOpen) return;
    // On the document, so it comes before the listeners on the window: a card open behind the
    // drawer closes on Escape too, and one press should only close what's in front.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      if (!e.defaultPrevented) closeDrawer(); // A menu in the drawer uses it first.
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [drawerOpen, closeDrawer]);

  return {
    drawerOpen,
    /** Opens the drawer, or puts it away without moving focus. */
    setDrawerOpen,
    /** Closes the drawer and gives focus back to **Chapters**. */
    closeDrawer,
    sidebarRef,
    drawerToggleRef,
    drawerCloseRef,
    /** The writer hid the list. Only wide screens go by it; the drawer opens and closes as usual. */
    chaptersHidden,
    hideChapters,
    openChapters,
    toggleChapters,
    hideRef,
  };
}

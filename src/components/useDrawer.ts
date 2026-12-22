import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

/** Where the chapter list is a drawer over the desk. Keep in step with .sidebar in styles.css. */
const DRAWER = "(max-width: 1024px)";

/**
 * The chapter drawer on tablets and phones: focus moves in when it opens, Tab stays inside, and
 * closing it gives focus back to **Chapters**.
 */
export function useDrawer() {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const sidebarRef = useRef<HTMLElement>(null);
  const drawerToggleRef = useRef<HTMLButtonElement>(null);
  const drawerCloseRef = useRef<HTMLButtonElement>(null);
  const closeDrawer = useCallback(() => {
    // Commit first so the desk is no longer inert when focus returns to it.
    flushSync(() => setDrawerOpen(false));
    if (window.matchMedia(DRAWER).matches) drawerToggleRef.current?.focus();
  }, []);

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
  };
}

import { useEffect, useRef } from "react";

/** Bring the item a search result opened into view and put the keyboard on it, once it's on the page. */
export function useFound<T extends HTMLElement>(found: boolean) {
  const item = useRef<T>(null);
  useEffect(() => {
    if (!found || !item.current) return;
    item.current.scrollIntoView({ block: "center" });
    item.current.focus({ preventScroll: true });
  }, [found]);
  return item;
}

import { useLayoutEffect, type RefObject } from "react";

/**
 * Side by side, an AI draft or a reference stays in view while the chapter scrolls beside it: it
 * fits between the desk bar and the word count at the foot of the desk, however many rows the bar
 * wraps to. Goes with `.beside-page` in side-panels.css.
 */
export function useFitInDesk(aside: RefObject<HTMLElement | null>, on: boolean) {
  useLayoutEffect(() => {
    const el = aside.current;
    const desk = el?.closest(".desk");
    if (!on || !el || !desk) return;
    const bar = desk.querySelector<HTMLElement>(".desk-bar");
    const status = desk.querySelector<HTMLElement>(".desk-status");
    const update = () => {
      const top = bar?.getBoundingClientRect().height ?? 0;
      el.style.setProperty("--split-top", `${top}px`);
      el.style.setProperty("--split-height", `${Math.max(0, desk.clientHeight - top - (status?.getBoundingClientRect().height ?? 0))}px`);
    };
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    for (const target of [desk, bar, status]) if (target) observer?.observe(target);
    window.addEventListener("resize", update);
    update();
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [aside, on]);
}

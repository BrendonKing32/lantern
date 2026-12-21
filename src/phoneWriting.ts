// Writing in a chapter on a phone (docs/design/phone-writing.md, step 1): the markdown as
// plain characters, and the page kept clear of the on-screen keyboard.

import { EditorView } from "@codemirror/view";

interface ViewportWindow {
  innerHeight: number;
  visualViewport?: { height: number; offsetTop: number } | null;
}

/**
 * How much of the bottom of the window the on-screen keyboard (or anything else the browser
 * draws over the page) covers. Browsers differ: some shrink the window, others only the
 * visual viewport, and some also scroll it, so measure what is actually visible.
 */
export function keyboardInset(win: ViewportWindow): number {
  const viewport = win.visualViewport;
  if (!viewport) return 0;
  const covered = win.innerHeight - viewport.offsetTop - viewport.height;
  // Rounding and zoom leave a pixel or two; treat that as nothing.
  return covered > 1 ? Math.round(covered) : 0;
}

/** Writing mode on a phone shows the literal text, with a class to style it by. */
export const plainTextPresentation = EditorView.editorAttributes.of({ class: "cm-plain-text" });

/**
 * Keep the caret above the keyboard and the save status sitting on it. Nothing changes
 * while no keyboard is up, so desktop scrolling is as before.
 */
export const keyboardScrollMargin = EditorView.scrollMargins.of(() => {
  const inset = keyboardInset(window);
  if (!inset) return null;
  const status = document.querySelector(".desk-status");
  return { bottom: inset + (status?.getBoundingClientRect().height ?? 0) };
});

/** Keep the text being shown clear of the grammar bar at the foot of the page. */
export const reviewBarScrollMargin = EditorView.scrollMargins.of(() => {
  const bar = document.querySelector(".review-bar");
  return bar ? { bottom: Math.max(0, window.innerHeight - bar.getBoundingClientRect().top + 12) } : null;
});

/**
 * Follow the visible viewport: `--keyboard-inset` on the root says how much of the window the
 * keyboard covers, and `changed` runs after each change. Returns a function that stops it.
 */
export function followVisibleViewport(changed: () => void): () => void {
  const root = document.documentElement;
  let last = -1;
  const update = () => {
    const inset = keyboardInset(window);
    if (inset === last) return;
    last = inset;
    // Set to 0px rather than removed: Chromium can keep using a removed value.
    root.style.setProperty("--keyboard-inset", `${inset}px`);
    root.classList.toggle("has-keyboard", inset > 0);
    changed();
  };
  const viewport = window.visualViewport;
  viewport?.addEventListener("resize", update);
  viewport?.addEventListener("scroll", update);
  window.addEventListener("resize", update);
  update();
  return () => {
    viewport?.removeEventListener("resize", update);
    viewport?.removeEventListener("scroll", update);
    window.removeEventListener("resize", update);
    root.style.setProperty("--keyboard-inset", "0px");
    root.classList.remove("has-keyboard");
  };
}

/**
 * On a phone, panels (History, Notes, peeks, the AI draft) open below the desk bar so
 * **Chapters**, **Edit** / **Done** and **More** stay in reach. `--desk-bar-bottom` on the root
 * follows where the bar ends, however many rows larger text wraps it to.
 */
export function followDeskBar(bar: HTMLElement): () => void {
  const root = document.documentElement;
  const update = () => {
    const bottom = Math.max(0, Math.round(bar.getBoundingClientRect().bottom));
    root.style.setProperty("--desk-bar-bottom", `${bottom}px`);
  };
  const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
  observer?.observe(bar);
  window.addEventListener("resize", update);
  window.visualViewport?.addEventListener("resize", update);
  update();
  return () => {
    observer?.disconnect();
    window.removeEventListener("resize", update);
    window.visualViewport?.removeEventListener("resize", update);
    root.style.setProperty("--desk-bar-bottom", "0px");
  };
}

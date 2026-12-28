import { useCallback, useEffect, useRef, useState } from "react";
import { dimmingEnabled, focusRemembered, isFocusShortcut, keepAwake, rememberFocus, setDimmingEnabled, setTypewriterEnabled, typewriterEnabled } from "../focusMode";
import { isReadAloudShortcut } from "../readAloudEditor";
import type { EditorControls } from "./ChapterEditor";

interface Options {
  /** Whether Write is the view showing. */
  writing: boolean;
  /** Whether there's a chapter open. */
  hasChapter: boolean;
  /** Whether the novel has loaded. */
  loaded: boolean;
  /** Clears the desk before focus mode starts: the view, menus, drawer and panels. False to stay as things are. */
  prepare: () => boolean;
  /** Whether a link's or scene's card is open: Escape closes it before leaving focus mode. */
  cardOpen: boolean;
  canReadAloud: boolean;
  controls: { current: EditorControls | null };
}

/**
 * Focus mode: the page alone, for long sessions. Everything but the chapter
 * is put away, and a quiet bar at the foot comes back when the mouse moves.
 * The read-aloud shortcut is here too, as the two share one key handler.
 */
export function useFocusMode({ writing, hasChapter, loaded, prepare, cardOpen, canReadAloud, controls }: Options) {
  const [focus, setFocus] = useState(() => writing && focusRemembered());
  const [typewriterOn, setTypewriterOn] = useState(typewriterEnabled);
  useEffect(() => setTypewriterEnabled(typewriterOn), [typewriterOn]);
  const [dimmingOn, setDimmingOn] = useState(dimmingEnabled);
  useEffect(() => setDimmingEnabled(dimmingOn), [dimmingOn]);
  useEffect(() => rememberFocus(focus), [focus]);
  // Whether the browser went full screen for focus mode (so leaving it leaves focus mode too).
  const focusFullscreen = useRef(false);
  const enterFocus = () => {
    if (!hasChapter) return;
    if (!prepare()) return;
    setFocus(true);
    const root = document.documentElement;
    if (!document.fullscreenElement && root.requestFullscreen) {
      root.requestFullscreen({ navigationUI: "hide" }).then(
        () => { focusFullscreen.current = true; },
        () => {}, // Not allowed here (iOS Safari, an embedded frame): focus mode works in the window.
      );
    }
  };
  const leaveFocus = useCallback(() => {
    setFocus(false);
    if (focusFullscreen.current && document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    focusFullscreen.current = false;
  }, []);
  useEffect(() => {
    if (!focus) return;
    // Escape in full screen is taken by the browser, so follow it out of full screen.
    const onFullscreen = () => {
      if (!document.fullscreenElement && focusFullscreen.current) {
        focusFullscreen.current = false;
        setFocus(false);
      }
    };
    document.addEventListener("fullscreenchange", onFullscreen);
    const release = keepAwake();
    return () => {
      document.removeEventListener("fullscreenchange", onFullscreen);
      release();
    };
  }, [focus]);
  // Only the chapter editor has a focus mode.
  useEffect(() => {
    if (focus && (!writing || (loaded && !hasChapter))) leaveFocus();
  }, [focus, writing, loaded, hasChapter, leaveFocus]);
  const enterFocusRef = useRef(enterFocus);
  enterFocusRef.current = enterFocus;
  // Ctrl+Alt+P reads the open chapter aloud, or pauses and resumes it.
  const canReadAloudRef = useRef(canReadAloud);
  canReadAloudRef.current = canReadAloud;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isReadAloudShortcut(e)) {
        if (!canReadAloudRef.current) return;
        e.preventDefault();
        controls.current?.toggleReadAloud?.();
        return;
      }
      if (isFocusShortcut(e)) {
        e.preventDefault();
        if (focus) leaveFocus();
        else enterFocusRef.current();
        return;
      }
      // Leave on Escape, unless something on the page (a menu, a link peek) used it first.
      if (focus && e.key === "Escape" && !e.defaultPrevented && !cardOpen) leaveFocus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [focus, leaveFocus, cardOpen, controls]);
  // The foot bar shows while the mouse moves and fades once writing resumes.
  const [stirred, setStirred] = useState(false);
  useEffect(() => {
    if (!focus) return;
    let timer = 0;
    let shown = false;
    const show = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" && e.type === "pointermove") return;
      window.clearTimeout(timer);
      if (!shown) { shown = true; setStirred(true); }
      timer = window.setTimeout(() => { shown = false; setStirred(false); }, 2500);
    };
    const hide = (e: KeyboardEvent) => {
      if (!shown || e.metaKey || e.ctrlKey || e.altKey || e.key === "Tab" || e.key === "Shift") return;
      window.clearTimeout(timer);
      shown = false;
      setStirred(false);
    };
    window.addEventListener("pointermove", show);
    window.addEventListener("pointerdown", show);
    window.addEventListener("keydown", hide);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pointermove", show);
      window.removeEventListener("pointerdown", show);
      window.removeEventListener("keydown", hide);
      setStirred(false);
    };
  }, [focus]);

  return { focus, enterFocus, leaveFocus, stirred, typewriterOn, setTypewriterOn, dimmingOn, setDimmingOn };
}

/**
 * The AI draft opens in a tray over the page, or side by side with the chapter
 * on screens wide enough for two columns of prose. The choice is kept per device.
 */

const SPLIT_KEY = "lantern:ai-draft:split";

/** Wide enough for the chapter and the AI draft side by side (the sidebar stays put above this). */
export const SPLIT_MEDIA = "(min-width: 1025px)";

export function draftSplitRemembered(): boolean {
  try {
    return localStorage.getItem(SPLIT_KEY) === "on";
  } catch {
    return false;
  }
}

export function rememberDraftSplit(on: boolean): void {
  try {
    localStorage.setItem(SPLIT_KEY, on ? "on" : "off");
  } catch {
    // Storage can be unavailable (private windows); the choice just isn't kept.
  }
}

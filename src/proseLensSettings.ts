import { lensById, type LensId } from "./proseLens";
import type { LensOptions } from "./proseLens/types";

/** The lens in use, kept for this tab, and the options, kept on this device. */

const LENS_KEY = "lantern:proseLens";
const OPTIONS_KEY = "lantern:proseLens:options";

export const DEFAULT_LENS_OPTIONS: LensOptions = { skipDialogue: true, echoDistance: 75 };

/** Kept for the tab only, so Lantern never opens to a marked-up page on another day. */
export function rememberedLens(): LensId | null {
  try {
    return lensById(sessionStorage.getItem(LENS_KEY))?.id ?? null;
  } catch {
    return null;
  }
}

export function rememberLens(id: LensId | null): void {
  try {
    if (id) sessionStorage.setItem(LENS_KEY, id);
    else sessionStorage.removeItem(LENS_KEY);
  } catch {
    // Not kept; the lens still works for this page.
  }
}

export function readLensOptions(): LensOptions {
  try {
    const saved = JSON.parse(localStorage.getItem(OPTIONS_KEY) ?? "{}") as Partial<LensOptions> | null;
    return {
      skipDialogue: typeof saved?.skipDialogue === "boolean" ? saved.skipDialogue : DEFAULT_LENS_OPTIONS.skipDialogue,
      echoDistance: saved?.echoDistance && [30, 75, 150].includes(saved.echoDistance) ? saved.echoDistance : DEFAULT_LENS_OPTIONS.echoDistance,
    };
  } catch {
    return DEFAULT_LENS_OPTIONS;
  }
}

export function saveLensOptions(options: LensOptions): void {
  try {
    localStorage.setItem(OPTIONS_KEY, JSON.stringify(options));
  } catch {
    // Not kept beyond this page.
  }
}

// Colour themes. Each built-in one is a set of CSS tokens in styles.css,
// switched by data-theme on <html>. Custom themes (customThemes.ts) start from
// a built-in one and override its tokens inline. The choice lives on this
// device only.

import {
  COLOR_TOKENS,
  DERIVED_TOKENS,
  MAX_THEMES,
  cssColorToHex,
  isCustomId,
  loadCustomThemes,
  storeCustomThemes,
  themeProperties,
  type CustomTheme,
  type ThemeColors,
} from "./customThemes";

export const THEMES = [
  { id: "lantern", name: "Lantern", night: "#1b2230" },
  { id: "hearth", name: "Hearth", night: "#1f1814" },
  { id: "pine", name: "Pine", night: "#141d1a" },
  { id: "tide", name: "Tide", night: "#0f1d24" },
  { id: "shadow", name: "Shadow", night: "#1b1725" },
  { id: "github-dark", name: "GitHub Dark", night: "#0d1117" },
  { id: "github-light", name: "GitHub Light", night: "#ffffff" },
  { id: "clay", name: "Clay", night: "#262624" },
  { id: "halloween", name: "Halloween", night: "#16121c" },
  { id: "christmas", name: "Christmas", night: "#0f1f19" },
  { id: "parchment", name: "Parchment", night: "#f4ecdc" },
] as const;

export type BuiltinThemeId = (typeof THEMES)[number]["id"];
/** A built-in theme id, or a custom theme's id (`custom-…`). */
export type ThemeId = BuiltinThemeId | (string & {});

export const BUILTIN_IDS: readonly string[] = THEMES.map((t) => t.id);

const KEY = "lantern:theme";
const listeners = new Set<(t: ThemeId) => void>();

function isBuiltin(v: unknown): v is BuiltinThemeId {
  return THEMES.some((t) => t.id === v);
}

export function getTheme(): ThemeId {
  try {
    const v = localStorage.getItem(KEY);
    if (isBuiltin(v)) return v;
    if (v && isCustomId(v) && loadCustomThemes().some((t) => t.id === v)) return v;
  } catch {
    // storage blocked: fall through to the default
  }
  return "lantern";
}

/** The custom themes saved on this device. */
export function getCustomThemes(): CustomTheme[] {
  return loadCustomThemes();
}

function clearInline(root: HTMLElement) {
  for (const { key } of COLOR_TOKENS) root.style?.removeProperty(`--${key}`);
  for (const key of DERIVED_TOKENS) root.style?.removeProperty(`--${key}`);
  root.style?.removeProperty("color-scheme");
}

function setBase(root: HTMLElement, base: string) {
  if (base === "lantern" || !isBuiltin(base)) root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", base);
}

function setBrowserColor(color: string) {
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", color);
}

/** Shows a theme's colours on the page without saving anything. */
export function applyColors(base: string, colors: ThemeColors) {
  const root = document.documentElement;
  setBase(root, base);
  const props = themeProperties(colors);
  for (const [key, value] of Object.entries(props)) root.style?.setProperty(`--${key}`, value);
  const light = props["tint-rgb"] !== "255 255 255";
  root.style?.setProperty("color-scheme", light ? "light" : "dark");
  setBrowserColor(colors.night);
}

function apply(id: ThemeId) {
  const root = document.documentElement;
  const custom = isCustomId(id) ? loadCustomThemes().find((t) => t.id === id) : undefined;
  if (custom) {
    applyColors(custom.base, custom.colors);
    return;
  }
  clearInline(root);
  const builtin = isBuiltin(id) ? id : "lantern";
  setBase(root, builtin);
  setBrowserColor(THEMES.find((t) => t.id === builtin)!.night);
}

export function setTheme(id: ThemeId) {
  try {
    localStorage.setItem(KEY, id);
  } catch {
    // still apply it for this visit
  }
  apply(id);
  listeners.forEach((l) => l(id));
}

/** Puts the saved choice back, after a preview. */
export function restoreTheme() {
  apply(getTheme());
}

export function onThemeChange(l: (t: ThemeId) => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function initTheme() {
  apply(getTheme());
}

/**
 * Reads a built-in theme's colours from styles.css, so a new custom theme can
 * start from them. Leaves the page showing the saved theme afterwards.
 */
export function readBuiltinColors(base: BuiltinThemeId): ThemeColors {
  const root = document.documentElement;
  clearInline(root);
  setBase(root, base);
  const style = getComputedStyle(root);
  const colors = {} as ThemeColors;
  for (const { key } of COLOR_TOKENS) {
    colors[key] = cssColorToHex(style.getPropertyValue(`--${key}`)) ?? "#808080";
  }
  restoreTheme();
  return colors;
}

/** Saves (adds or replaces) a custom theme and switches to it. False if the device won't store it. */
export function saveCustomTheme(theme: CustomTheme): { ok: true } | { ok: false; error: string } {
  const list = loadCustomThemes();
  const at = list.findIndex((t) => t.id === theme.id);
  if (at < 0 && list.length >= MAX_THEMES) {
    return { ok: false, error: `This device holds up to ${MAX_THEMES} themes. Delete one you don't use, then save again.` };
  }
  const next = at < 0 ? [...list, theme] : list.map((t, i) => (i === at ? theme : t));
  if (!storeCustomThemes(next)) {
    return { ok: false, error: "This browser won't store themes (private browsing or blocked site data). The theme wasn't saved." };
  }
  setTheme(theme.id);
  return { ok: true };
}

/** Deletes a custom theme. If it was the one in use, Lantern goes back to its base theme. */
export function deleteCustomTheme(id: string): boolean {
  const list = loadCustomThemes();
  const theme = list.find((t) => t.id === id);
  if (!theme) return true;
  if (!storeCustomThemes(list.filter((t) => t.id !== id))) return false;
  if (readSaved() === id) setTheme(isBuiltin(theme.base) ? theme.base : "lantern");
  else listeners.forEach((l) => l(getTheme()));
  return true;
}

function readSaved(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

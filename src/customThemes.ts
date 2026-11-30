// Themes the writer designs. A custom theme starts from one of the built-in
// themes (so any rules styles.css keys to that theme still apply) and
// overrides its colour tokens with inline custom properties on <html>.
// Like the built-in choice, custom themes live on this device only; a theme
// code (JSON) carries one to another device.

import { z } from "zod";

/** The colours a writer can set, in the order the designer shows them. */
export const COLOR_TOKENS = [
  { key: "night", group: "Room", label: "Background", hint: "The room behind the page" },
  { key: "shade", group: "Room", label: "Panels", hint: "Sidebars, cards and inputs" },
  { key: "chip", group: "Room", label: "Chips", hint: "Tags and small badges" },
  { key: "rule", group: "Room", label: "Lines", hint: "Borders and dividers" },
  { key: "page-text", group: "Text", label: "Manuscript text", hint: "Your chapters in the editor" },
  { key: "wick", group: "Text", label: "Interface text", hint: "Titles, labels and buttons" },
  { key: "text-soft", group: "Text", label: "Soft text", hint: "Secondary labels" },
  { key: "text-faint", group: "Text", label: "Faint text", hint: "Hints, counts and dates" },
  { key: "mark", group: "Text", label: "Markdown marks", hint: "#, * and other syntax in the editor" },
  { key: "lamp", group: "Accents", label: "Lamp", hint: "Main buttons, links and highlights" },
  { key: "lamp-ink", group: "Accents", label: "Text on lamp", hint: "Words on lamp-coloured buttons" },
  { key: "rose", group: "Accents", label: "Warnings", hint: "Errors and things to fix" },
  { key: "sage", group: "Accents", label: "Done", hint: "Goals met and success notes" },
] as const;

export type ColorKey = (typeof COLOR_TOKENS)[number]["key"];
export type ThemeColors = Record<ColorKey, string>;

/** Every custom property a custom theme sets, so switching away can clear them all. */
export const DERIVED_TOKENS = [
  "lamp-hover",
  "lamp-rgb",
  "glow-rgb",
  "rose-rgb",
  "tint-rgb",
  "shadow-rgb",
  "selection",
] as const;

export interface CustomTheme {
  id: string;
  name: string;
  /** The built-in theme this one starts from. */
  base: string;
  colors: ThemeColors;
}

export const CUSTOM_PREFIX = "custom-";
const STORE_KEY = "lantern:custom-themes";
export const MAX_NAME = 40;
export const MAX_THEMES = 30;

// ---------- colour maths ----------

const HEX = /^#[0-9a-f]{6}$/i;

/** Reads #rgb or #rrggbb (any case, surrounding space allowed); null if it isn't one. */
export function normalizeHex(value: string): string | null {
  const v = value.trim().toLowerCase();
  if (HEX.test(v)) return v;
  const short = v.match(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/);
  if (short) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`;
  return null;
}

/** Turns a computed CSS colour (#hex or rgb()) into #rrggbb; null for anything else. */
export function cssColorToHex(value: string): string | null {
  const hex = normalizeHex(value);
  if (hex) return hex;
  const m = value.trim().match(/^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i);
  if (!m) return null;
  return toHex([Number(m[1]), Number(m[2]), Number(m[3])]);
}

type Rgb = [number, number, number];

function toRgb(hex: string): Rgb {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function toHex(rgb: Rgb): string {
  return `#${rgb.map((c) => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, "0")).join("")}`;
}

/** Mixes `amount` (0–1) of `b` into `a`. */
export function mix(a: string, b: string, amount: number): string {
  const x = toRgb(a);
  const y = toRgb(b);
  return toHex([0, 1, 2].map((i) => x[i] + (y[i] - x[i]) * amount) as Rgb);
}

function channels(hex: string): string {
  return toRgb(hex).join(" ");
}

/** WCAG relative luminance. */
export function luminance(hex: string): number {
  const [r, g, b] = toRgb(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio, 1–21. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

export function isLight(colors: Pick<ThemeColors, "night">): boolean {
  return luminance(colors.night) > 0.4;
}

/** Every custom property value for a theme: the writer's colours plus the ones worked out from them. */
export function themeProperties(colors: ThemeColors): Record<string, string> {
  const light = isLight(colors);
  const props: Record<string, string> = {};
  for (const { key } of COLOR_TOKENS) props[key] = colors[key];
  // Hover moves the lamp a little toward the text colour: lighter on dark rooms, darker on light ones.
  props["lamp-hover"] = mix(colors.lamp, colors.wick, 0.2);
  props["lamp-rgb"] = channels(colors.lamp);
  props["glow-rgb"] = channels(colors.lamp);
  props["rose-rgb"] = channels(colors.rose);
  // Translucent tints lift a dark room and darken a light one.
  props["tint-rgb"] = light ? channels(mix(colors.wick, "#000000", 0.3)) : "255 255 255";
  props["shadow-rgb"] = channels(mix(colors.night, "#000000", light ? 0.7 : 0.8));
  props["selection"] = `rgb(${props["lamp-rgb"]} / ${light ? 0.2 : 0.26})`;
  return props;
}

// ---------- readability ----------

export interface ContrastCheck {
  label: string;
  fg: ColorKey;
  bg: ColorKey;
  ratio: number;
  min: number;
  ok: boolean;
}

const CHECKS: { label: string; fg: ColorKey; bg: ColorKey; min: number }[] = [
  { label: "Manuscript text on the background", fg: "page-text", bg: "night", min: 7 },
  { label: "Interface text on panels", fg: "wick", bg: "shade", min: 4.5 },
  { label: "Soft text on the background", fg: "text-soft", bg: "night", min: 4.5 },
  { label: "Faint text on the background", fg: "text-faint", bg: "night", min: 4.5 },
  { label: "Text on lamp buttons", fg: "lamp-ink", bg: "lamp", min: 4.5 },
  { label: "Lamp links on the background", fg: "lamp", bg: "night", min: 3 },
  { label: "Warnings on the background", fg: "rose", bg: "night", min: 4.5 },
  { label: "Markdown marks on the background", fg: "mark", bg: "night", min: 2 },
];

/** The pairs the app relies on being readable, with WCAG ratios. */
export function contrastChecks(colors: ThemeColors): ContrastCheck[] {
  return CHECKS.map((c) => {
    const ratio = contrast(colors[c.fg], colors[c.bg]);
    return { ...c, ratio, ok: ratio >= c.min };
  });
}

// ---------- storage ----------

const hexColor = z.string().transform((v, ctx) => {
  const hex = normalizeHex(v);
  if (!hex) {
    ctx.addIssue({ code: "custom", message: `"${v.slice(0, 20)}" isn't a colour like #1b2230` });
    return z.NEVER;
  }
  return hex;
});

const colorsSchema = z.object(
  Object.fromEntries(COLOR_TOKENS.map(({ key }) => [key, hexColor])) as Record<ColorKey, typeof hexColor>,
);

const storedSchema = z.object({
  id: z.string().startsWith(CUSTOM_PREFIX).max(64),
  name: z.string().trim().min(1).max(MAX_NAME),
  base: z.string().max(40),
  colors: colorsSchema,
});

export function newThemeId(): string {
  const random = typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID().slice(0, 8)
    : Math.random().toString(36).slice(2, 10);
  return `${CUSTOM_PREFIX}${random}`;
}

export function isCustomId(id: string): boolean {
  return id.startsWith(CUSTOM_PREFIX);
}

/** The themes saved on this device. Broken entries are skipped, not fatal. */
export function loadCustomThemes(): CustomTheme[] {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(STORE_KEY);
  } catch {
    return [];
  }
  if (!raw) return [];
  try {
    const list: unknown = JSON.parse(raw);
    if (!Array.isArray(list)) return [];
    return list.flatMap((item) => {
      const parsed = storedSchema.safeParse(item);
      return parsed.success ? [parsed.data] : [];
    });
  } catch {
    return [];
  }
}

/** Saves the list; false if this device won't store it. */
export function storeCustomThemes(themes: CustomTheme[]): boolean {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(themes));
    return true;
  } catch {
    return false;
  }
}

// ---------- theme codes (moving a theme between devices) ----------

const codeSchema = z.object({
  lantern_theme: z.literal(1),
  name: z.string().trim().min(1).max(MAX_NAME),
  base: z.string().max(40),
  colors: colorsSchema,
});

export function themeCode(theme: CustomTheme): string {
  return JSON.stringify({ lantern_theme: 1, name: theme.name, base: theme.base, colors: theme.colors });
}

/** Reads a pasted theme code into a new theme (with a fresh id), or says what's wrong with it. */
export function parseThemeCode(
  text: string,
  knownBases: readonly string[],
): { theme: CustomTheme } | { error: string } {
  let data: unknown;
  try {
    data = JSON.parse(text.trim());
  } catch {
    return { error: "That isn't a theme code. Copy the whole code from Export theme code and paste it here." };
  }
  const parsed = codeSchema.safeParse(data);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const detail = issue?.code === "custom" ? ` ${issue.message}.` : "";
    return { error: `That theme code is incomplete or damaged.${detail} Copy it again from the other device.` };
  }
  const { name, base, colors } = parsed.data;
  return {
    theme: {
      id: newThemeId(),
      name,
      base: knownBases.includes(base) ? base : knownBases[0],
      colors,
    },
  };
}

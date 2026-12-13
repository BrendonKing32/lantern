import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  COLOR_TOKENS,
  contrast,
  contrastChecks,
  cssColorToHex,
  loadCustomThemes,
  mix,
  normalizeHex,
  parseThemeCode,
  storeCustomThemes,
  themeCode,
  themeProperties,
  type CustomTheme,
  type ThemeColors,
} from "./customThemes";

// Lantern's own colours, from styles.css.
const LANTERN: ThemeColors = {
  night: "#1b2230",
  shade: "#212a3a",
  chip: "#36393f",
  rule: "#313d52",
  "page-text": "#ece3ce",
  wick: "#e9dfc9",
  "text-soft": "#c5c0b3",
  "text-faint": "#9fa6b4",
  mark: "#6f7a90",
  lamp: "#f2c46d",
  "lamp-ink": "#2a1f0c",
  rose: "#e8908c",
  sage: "#8fb996",
};

const PARCHMENT: ThemeColors = {
  ...LANTERN,
  night: "#f4ecdc",
  shade: "#ebe1cd",
  "page-text": "#2f261b",
  wick: "#3a2f22",
  "text-soft": "#4b4134",
  "text-faint": "#635848",
  lamp: "#824d16",
  "lamp-ink": "#fff8ec",
  rose: "#973d35",
};

describe("colour helpers", () => {
  it("reads hex and computed rgb() colours", () => {
    expect(normalizeHex(" #ABC ")).toBe("#aabbcc");
    expect(normalizeHex("#1B2230")).toBe("#1b2230");
    expect(normalizeHex("red")).toBeNull();
    expect(normalizeHex("#12345")).toBeNull();
    expect(cssColorToHex(" #f2c46d")).toBe("#f2c46d");
    expect(cssColorToHex("rgb(27, 34, 48)")).toBe("#1b2230");
    expect(cssColorToHex("rgb(27 34 48 / 0.5)")).toBe("#1b2230");
    expect(cssColorToHex("")).toBeNull();
  });

  it("mixes colours and measures WCAG contrast", () => {
    expect(mix("#000000", "#ffffff", 0.5)).toBe("#808080");
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrast("#ffffff", "#ffffff")).toBeCloseTo(1, 5);
  });
});

describe("theme properties", () => {
  it("works out the derived tokens for a dark theme", () => {
    const props = themeProperties(LANTERN);
    for (const { key } of COLOR_TOKENS) expect(props[key]).toBe(LANTERN[key]);
    expect(props["lamp-rgb"]).toBe("242 196 109");
    expect(props["glow-rgb"]).toBe("242 196 109");
    expect(props["rose-rgb"]).toBe("232 144 140");
    expect(props["tint-rgb"]).toBe("255 255 255");
    expect(props["selection"]).toBe("rgb(242 196 109 / 0.26)");
    // Hover lightens the lamp toward the text on a dark room.
    expect(contrast(props["lamp-hover"], LANTERN.night)).toBeGreaterThan(contrast(LANTERN.lamp, LANTERN.night));
  });

  it("darkens tints and hover for a light theme", () => {
    const props = themeProperties(PARCHMENT);
    expect(props["tint-rgb"]).not.toBe("255 255 255");
    expect(contrast(props["lamp-hover"], PARCHMENT.night)).toBeGreaterThan(contrast(PARCHMENT.lamp, PARCHMENT.night));
  });
});

describe("readability checks", () => {
  it("passes the built-in Lantern colours", () => {
    expect(contrastChecks(LANTERN).filter((c) => !c.ok)).toEqual([]);
  });

  it("flags text that disappears into the background", () => {
    const low = contrastChecks({ ...LANTERN, "page-text": "#2a3242", "lamp-ink": "#f2c46d" }).filter((c) => !c.ok);
    expect(low.map((c) => c.label)).toEqual(["Manuscript text on the background", "Text on lamp buttons"]);
    expect(low[0].ratio).toBeLessThan(low[0].min);
  });
});

describe("saved themes", () => {
  let saved: Map<string, string>;
  beforeEach(() => {
    saved = new Map();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  const theme: CustomTheme = { id: "custom-abc", name: "Harbour", base: "tide", colors: LANTERN };

  it("round-trips through device storage", () => {
    expect(storeCustomThemes([theme])).toBe(true);
    expect(loadCustomThemes()).toEqual([theme]);
  });

  it("skips damaged entries instead of failing", () => {
    saved.set("lantern:custom-themes", JSON.stringify([
      theme,
      { id: "custom-bad", name: "Broken", base: "lantern", colors: { ...LANTERN, lamp: "yellow" } },
      { id: "not-custom", name: "Imposter", base: "lantern", colors: LANTERN },
      "junk",
    ]));
    expect(loadCustomThemes()).toEqual([theme]);
    saved.set("lantern:custom-themes", "{not json");
    expect(loadCustomThemes()).toEqual([]);
  });

  it("reports when storage is blocked", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => { throw new Error("blocked"); },
      setItem: () => { throw new Error("blocked"); },
    });
    expect(loadCustomThemes()).toEqual([]);
    expect(storeCustomThemes([theme])).toBe(false);
  });
});

describe("theme codes", () => {
  const theme: CustomTheme = { id: "custom-abc", name: "Harbour", base: "tide", colors: LANTERN };
  const bases = ["lantern", "tide", "parchment"];

  it("imports an exported theme as a new theme", () => {
    const result = parseThemeCode(themeCode(theme), bases);
    if (!("theme" in result)) throw new Error(result.error);
    expect(result.theme.name).toBe("Harbour");
    expect(result.theme.base).toBe("tide");
    expect(result.theme.colors).toEqual(LANTERN);
    expect(result.theme.id).not.toBe(theme.id);
    expect(result.theme.id.startsWith("custom-")).toBe(true);
  });

  it("accepts short hex colours and falls back to Lantern for an unknown base", () => {
    const code = JSON.parse(themeCode(theme));
    code.colors.lamp = "#FC0";
    code.base = "from-the-future";
    const result = parseThemeCode(JSON.stringify(code), bases);
    if (!("theme" in result)) throw new Error(result.error);
    expect(result.theme.colors.lamp).toBe("#ffcc00");
    expect(result.theme.base).toBe("lantern");
  });

  it("says what's wrong with a bad code", () => {
    expect(parseThemeCode("hello", bases)).toEqual({ error: expect.stringContaining("isn't a theme code") });
    const missing = JSON.parse(themeCode(theme));
    delete missing.colors.rose;
    expect(parseThemeCode(JSON.stringify(missing), bases)).toEqual({ error: expect.stringContaining("incomplete or damaged") });
    const bad = JSON.parse(themeCode(theme));
    bad.colors.rose = "url(javascript:alert(1))";
    const result = parseThemeCode(JSON.stringify(bad), bases);
    expect(result).toEqual({ error: expect.stringContaining("isn't a colour") });
  });
});

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThemePicker } from "./components/ThemePicker";
import {
  applyColors,
  deleteCustomTheme,
  getCustomThemes,
  getTheme,
  initTheme,
  restoreTheme,
  saveCustomTheme,
  setTheme,
} from "./theme";

describe("GitHub Dark theme", () => {
  let saved: Map<string, string>;
  let attributes: Map<string, string>;
  let browserColor: Map<string, string>;

  beforeEach(() => {
    saved = new Map();
    attributes = new Map();
    browserColor = new Map();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value),
    });
    vi.stubGlobal("document", {
      documentElement: {
        setAttribute: (name: string, value: string) => attributes.set(name, value),
        removeAttribute: (name: string) => attributes.delete(name),
      },
      querySelector: (selector: string) => selector === 'meta[name="theme-color"]'
        ? { setAttribute: (name: string, value: string) => browserColor.set(name, value) }
        : null,
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  it("offers GitHub Dark and restores the selection after a reload", () => {
    initTheme();
    const defaultColor = browserColor.get("content");
    expect(renderToStaticMarkup(createElement(ThemePicker))).toContain(
      '<option value="github-dark">GitHub Dark</option>',
    );

    setTheme("github-dark");
    expect(getTheme()).toBe("github-dark");
    expect(attributes.get("data-theme")).toBe("github-dark");
    const selectedColor = browserColor.get("content");
    expect(selectedColor).not.toBe(defaultColor);
    expect(renderToStaticMarkup(createElement(ThemePicker))).toContain(
      '<option value="github-dark" selected="">GitHub Dark</option>',
    );

    attributes.clear();
    browserColor.clear();
    initTheme();
    expect(attributes.get("data-theme")).toBe("github-dark");
    expect(browserColor.get("content")).toBe(selectedColor);

    setTheme("lantern");
    expect(getTheme()).toBe("lantern");
    expect(attributes.has("data-theme")).toBe(false);
    expect(browserColor.get("content")).toBe(defaultColor);
  });

  it("applies GitHub Dark even when device storage is blocked", () => {
    vi.stubGlobal("localStorage", {
      setItem: () => { throw new Error("storage blocked"); },
    });

    setTheme("github-dark");
    expect(attributes.get("data-theme")).toBe("github-dark");
    expect(browserColor.get("content")).toBeTruthy();
  });
});

describe("Clay theme", () => {
  let attributes: Map<string, string>;
  let browserColor: Map<string, string>;

  beforeEach(() => {
    const saved = new Map<string, string>();
    attributes = new Map();
    browserColor = new Map();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value),
    });
    vi.stubGlobal("document", {
      documentElement: {
        setAttribute: (name: string, value: string) => attributes.set(name, value),
        removeAttribute: (name: string) => attributes.delete(name),
      },
      querySelector: (selector: string) => selector === 'meta[name="theme-color"]'
        ? { setAttribute: (name: string, value: string) => browserColor.set(name, value) }
        : null,
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  it("offers Clay and restores the selection after a reload", () => {
    expect(renderToStaticMarkup(createElement(ThemePicker))).toContain(
      '<option value="clay">Clay</option>',
    );

    setTheme("clay");
    expect(attributes.get("data-theme")).toBe("clay");
    expect(browserColor.get("content")).toBe("#262624");

    attributes.clear();
    initTheme();
    expect(getTheme()).toBe("clay");
    expect(attributes.get("data-theme")).toBe("clay");
  });
});

describe("custom themes", () => {
  let saved: Map<string, string>;
  let attributes: Map<string, string>;
  let inline: Map<string, string>;
  let browserColor: Map<string, string>;

  const colors = {
    night: "#101820", shade: "#18222c", chip: "#22303c", rule: "#2c3c4a",
    "page-text": "#f0ead8", wick: "#ece4d0", "text-soft": "#c8c0ae", "text-faint": "#a0a8b0",
    mark: "#6a7a88", lamp: "#e0b050", "lamp-ink": "#20180a", rose: "#e89088", sage: "#90b898",
  };

  beforeEach(() => {
    saved = new Map();
    attributes = new Map();
    inline = new Map();
    browserColor = new Map();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value),
    });
    vi.stubGlobal("document", {
      documentElement: {
        setAttribute: (name: string, value: string) => attributes.set(name, value),
        removeAttribute: (name: string) => attributes.delete(name),
        style: {
          setProperty: (name: string, value: string) => inline.set(name, value),
          removeProperty: (name: string) => inline.delete(name),
        },
      },
      querySelector: (selector: string) => selector === 'meta[name="theme-color"]'
        ? { setAttribute: (name: string, value: string) => browserColor.set(name, value) }
        : null,
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  it("saves a theme, applies it over its base, and restores it after a reload", () => {
    const result = saveCustomTheme({ id: "custom-harbour", name: "Harbour", base: "tide", colors });
    expect(result).toEqual({ ok: true });
    expect(getTheme()).toBe("custom-harbour");
    expect(attributes.get("data-theme")).toBe("tide");
    expect(inline.get("--night")).toBe("#101820");
    expect(inline.get("--lamp-rgb")).toBe("224 176 80");
    expect(inline.get("color-scheme")).toBe("dark");
    expect(browserColor.get("content")).toBe("#101820");

    attributes.clear();
    inline.clear();
    initTheme();
    expect(attributes.get("data-theme")).toBe("tide");
    expect(inline.get("--page-text")).toBe("#f0ead8");

    const html = renderToStaticMarkup(createElement(ThemePicker));
    expect(html).toContain('<optgroup label="Your themes">');
    expect(html).toContain('<option value="custom-harbour" selected="">Harbour</option>');
    expect(html).toContain("Design a theme…");
  });

  it("clears every inline colour when switching back to a built-in theme", () => {
    saveCustomTheme({ id: "custom-harbour", name: "Harbour", base: "tide", colors });
    setTheme("parchment");
    expect(inline.size).toBe(0);
    expect(attributes.get("data-theme")).toBe("parchment");
  });

  it("previews without saving, and puts the saved theme back", () => {
    setTheme("clay");
    applyColors("lantern", colors);
    expect(attributes.has("data-theme")).toBe(false);
    expect(inline.get("--lamp")).toBe("#e0b050");
    expect(getTheme()).toBe("clay");
    restoreTheme();
    expect(inline.size).toBe(0);
    expect(attributes.get("data-theme")).toBe("clay");
  });

  it("goes back to the base theme when the theme in use is deleted", () => {
    saveCustomTheme({ id: "custom-harbour", name: "Harbour", base: "tide", colors });
    expect(deleteCustomTheme("custom-harbour")).toBe(true);
    expect(getCustomThemes()).toEqual([]);
    expect(getTheme()).toBe("tide");
    expect(inline.size).toBe(0);
  });

  it("falls back to Lantern when the saved custom theme is missing", () => {
    saved.set("lantern:theme", "custom-gone");
    expect(getTheme()).toBe("lantern");
  });
});

describe("GitHub Light theme", () => {
  let attributes: Map<string, string>;
  let browserColor: Map<string, string>;

  beforeEach(() => {
    const saved = new Map<string, string>();
    attributes = new Map();
    browserColor = new Map();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value),
    });
    vi.stubGlobal("document", {
      documentElement: {
        setAttribute: (name: string, value: string) => attributes.set(name, value),
        removeAttribute: (name: string) => attributes.delete(name),
      },
      querySelector: (selector: string) => selector === 'meta[name="theme-color"]'
        ? { setAttribute: (name: string, value: string) => browserColor.set(name, value) }
        : null,
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  it("offers GitHub Light and restores the selection after a reload", () => {
    expect(renderToStaticMarkup(createElement(ThemePicker))).toContain(
      '<option value="github-light">GitHub Light</option>',
    );

    setTheme("github-light");
    expect(attributes.get("data-theme")).toBe("github-light");
    expect(browserColor.get("content")).toBe("#ffffff");

    attributes.clear();
    initTheme();
    expect(getTheme()).toBe("github-light");
    expect(attributes.get("data-theme")).toBe("github-light");
  });
});

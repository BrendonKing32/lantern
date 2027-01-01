import { describe, expect, it } from "vitest";
import { ariaShortcut, shortcutLabel, usesCommandKey } from "./shortcuts";

describe("shortcuts shown in menus", () => {
  it("uses Ctrl, or the Mac's symbols", () => {
    expect(shortcutLabel("Mod+Alt+M", false)).toBe("Ctrl+Alt+M");
    expect(shortcutLabel("Mod+Alt+M", true)).toBe("⌘⌥M");
    expect(shortcutLabel("Mod+Shift+/", false)).toBe("Ctrl+Shift+/");
    expect(shortcutLabel("Mod+Shift+/", true)).toBe("⌘⇧/");
    expect([shortcutLabel("F8", false), shortcutLabel("F8", true)]).toEqual(["F8", "F8"]);
  });

  it("names the keys for a screen reader", () => {
    expect(ariaShortcut("Mod+Alt+M", false)).toBe("Control+Alt+M");
    expect(ariaShortcut("Mod+Alt+M", true)).toBe("Meta+Alt+M");
  });

  it("knows a Mac from other computers", () => {
    expect(["MacIntel", "iPad", "Win32", "Linux x86_64"].map((p) => usesCommandKey(p))).toEqual([true, true, false, false]);
  });
});

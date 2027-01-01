import { describe, expect, it } from "vitest";
import { isChaptersShortcut } from "./useDrawer";

describe("the chapter list shortcut", () => {
  it("is Ctrl+Alt+S, or ⌘⌥S on a Mac where Option changes the key", () => {
    const key = (over: Partial<KeyboardEvent>) =>
      ({ code: "KeyS", key: "s", altKey: true, shiftKey: false, metaKey: false, ctrlKey: true, ...over }) as KeyboardEvent;
    expect(isChaptersShortcut(key({}))).toBe(true);
    expect(isChaptersShortcut(key({ ctrlKey: false, metaKey: true, key: "ß" }))).toBe(true);
    expect(isChaptersShortcut(key({ altKey: false }))).toBe(false);
    expect(isChaptersShortcut(key({ shiftKey: true }))).toBe(false);
    expect(isChaptersShortcut(key({ ctrlKey: false }))).toBe(false);
    expect(isChaptersShortcut(key({ code: "KeyA", key: "a" }))).toBe(false);
  });
});

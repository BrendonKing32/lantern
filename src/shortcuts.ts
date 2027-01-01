// Keyboard shortcuts as shown beside a menu item. Each is written as "Mod+Alt+M", where Mod is
// Ctrl, or ⌘ on a Mac. The keys themselves are handled where each tool lives.

const MAC_KEYS: Record<string, string> = { Mod: "⌘", Alt: "⌥", Shift: "⇧" };

/** Whether this device uses ⌘ for shortcuts. The editor decides the same way. */
export function usesCommandKey(platform = navigator.platform): boolean {
  return /Mac|iPhone|iPad|iPod/.test(platform);
}

/** What to show: "Ctrl+Alt+M", or "⌘⌥M" on a Mac. */
export function shortcutLabel(shortcut: string, mac = usesCommandKey()): string {
  const keys = shortcut.split("+");
  return mac ? keys.map((key) => MAC_KEYS[key] ?? key).join("") : keys.map((key) => (key === "Mod" ? "Ctrl" : key)).join("+");
}

/** The same shortcut for `aria-keyshortcuts`. */
export function ariaShortcut(shortcut: string, mac = usesCommandKey()): string {
  return shortcut.replace("Mod", mac ? "Meta" : "Control");
}

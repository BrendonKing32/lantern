// What a novel's style sheet keeps: the writer's own rules, and the names left out of it
// (docs/design/style-sheet.md). Everything else on the page is made fresh from the book.

/** A Story Guide entry left out by its id, or just one of its other names. */
export type HiddenName = string | { id: string; alias: string };

export interface StyleSheet {
  rules: string;
  hidden: HiddenName[];
  version: number;
}

export const NO_STYLE_SHEET: StyleSheet = { rules: "", hidden: [], version: 0 };

export const MAX_STYLE_RULES_CHARS = 20_000;
/** Most names left out of one novel's sheet. */
export const MAX_HIDDEN_NAMES = 5000;
export const MAX_HIDDEN_TEXT = 200;

const text = (v: unknown) => typeof v === "string" && v.length > 0 && v.length <= MAX_HIDDEN_TEXT;

/** The names in a list from outside, with only the fields a hidden name has, or null if any isn't one. */
export function hiddenNames(value: unknown): HiddenName[] | null {
  if (!Array.isArray(value) || value.length > MAX_HIDDEN_NAMES) return null;
  const out: HiddenName[] = [];
  for (const item of value as unknown[]) {
    if (text(item)) {
      out.push(item as string);
      continue;
    }
    if (!item || typeof item !== "object") return null;
    const { id, alias } = item as Record<string, unknown>;
    if (!text(id) || !text(alias)) return null;
    out.push({ id: id as string, alias: alias as string });
  }
  return out;
}

/** The names as a row keeps them. A damaged row leaves nothing out, and the page shows every tick. */
export function storedHiddenNames(json: unknown): HiddenName[] {
  try {
    return hiddenNames(JSON.parse(String(json))) ?? [];
  } catch {
    return [];
  }
}

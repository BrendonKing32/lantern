// Quick capture's field rules, shared by the shelf form and the Worker so both
// say the same thing (docs/design/phone-writing.md, Step 2). They are the
// existing Story Guide and scene card limits, enforced instead of truncated.

import type { CaptureKind } from "./types";

export const CAPTURE_KINDS: CaptureKind[] = ["note", "scene"];

export const CAPTURE_LIMITS: Record<CaptureKind, { title: number; text: number }> = {
  note: { title: 120, text: 200_000 },
  scene: { title: 200, text: 2_000 },
};

/**
 * The title as it will be saved: trimmed, and for a Story Guide name without
 * brackets or pipes, which would break [[links]] to it (as worker/handlers/bible.ts).
 */
export function captureTitle(kind: CaptureKind, title: string): string {
  const trimmed = title.trim();
  return kind === "note" ? trimmed.replace(/[[\]|]/g, "") : trimmed;
}

export interface CaptureProblem {
  field: "title" | "text";
  message: string;
}

/** The first thing that stops this capture being saved, or null. */
export function captureProblem(kind: CaptureKind, title: string, text: string): CaptureProblem | null {
  const limits = CAPTURE_LIMITS[kind];
  const cleaned = captureTitle(kind, title);
  const thing = kind === "note" ? "note" : "scene card";
  if (!cleaned) return { field: "title", message: `Give the ${thing} a title.` };
  if (cleaned.length > limits.title) {
    return {
      field: "title",
      message: kind === "note"
        ? `Story Guide names can be up to ${limits.title} characters. Shorten the title.`
        : `Scene titles can be up to ${limits.title} characters. Shorten the title.`,
    };
  }
  if (text.length > limits.text) {
    return {
      field: "text",
      message: kind === "note"
        ? `A Story Guide note can be up to ${limits.text.toLocaleString("en-US")} characters. Shorten the text.`
        : `A scene summary can be up to ${limits.text.toLocaleString("en-US")} characters. Shorten the text.`,
    };
  }
  return null;
}

export const CAPTURE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

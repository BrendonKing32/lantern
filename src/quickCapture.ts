// Quick capture from the shelf (docs/design/phone-writing.md, Step 2): what a
// failed request means for the writer's text, and refreshing the saved lists
// once a capture is confirmed. The form is in components/QuickCapture.tsx.

import { api, ApiError, INVALID_RESPONSE } from "./api";
import { cache } from "./local";
import { captureProblem } from "../shared/captures";
import type { BibleEntry, CaptureKind, CaptureResult, ProjectSummary, SceneListing } from "../shared/types";

/** One capture as sent. A retry after an uncertain result sends exactly this again. */
export interface SentCapture {
  captureId: string;
  projectId: string;
  kind: CaptureKind;
  title: string;
  text: string;
}

export const OFFLINE_MESSAGE = "Quick capture needs a connection. Reconnect to save.";

/** The novels a capture can go into: on the shelf, not archived (deleted ones aren't listed at all). */
export const captureNovels = (projects: ProjectSummary[]) => projects.filter((p) => !p.archived_at);

export const UNCERTAIN_MESSAGE =
  "Lantern couldn't confirm this was saved: the connection dropped before an answer came back, so it may or may not be saved. " +
  "Press Try again to send the same capture; it won't make a second copy. To change the text, try again first, then start a new capture. " +
  "If you close or reload this page first, check Story Guide or Scenes before capturing it again.";

/**
 * What a failed capture request means. `saved: "no"` when the server answered that nothing was
 * added, so the writer can edit and send again; `saved: "unknown"` when there was no usable answer,
 * so the same capture must be retried before the text can change.
 */
export type CaptureFailure =
  | { saved: "no"; message: string; field?: "title" | "text" }
  | { saved: "unknown"; message: string };

export function captureFailure(e: unknown): CaptureFailure {
  // No answer (offline, a dropped connection, an expired sign-in redirecting), or one this page
  // couldn't read: the request may have reached the server and been saved.
  if (!(e instanceof ApiError) || e.data?.code === INVALID_RESPONSE) return { saved: "unknown", message: UNCERTAIN_MESSAGE };
  const code = e.data?.code;
  // A gateway or crash after the save could also answer 5xx; only Lantern's own refusal is certain.
  if (e.status >= 500 && code !== "not_saved") return { saved: "unknown", message: UNCERTAIN_MESSAGE };
  if (e.status === 401) {
    return { saved: "no", message: "You're signed out, so this wasn't saved. Copy your text, then reload the page to sign in and capture it again." };
  }
  const field = e.data?.field === "title" || e.data?.field === "text" ? e.data.field : undefined;
  const message = e.status === 413 ? "That's too much to send at once. Shorten the text and try again." : e.message;
  return field ? { saved: "no", message, field } : { saved: "no", message };
}

/** Whether the captured note or card is still there, as far as a fresh list shows. */
export type CaptureCheck = "present" | "missing" | "unchecked";

interface RefreshDeps {
  bible: (projectId: string) => Promise<BibleEntry[]>;
  scenes: (projectId: string) => Promise<SceneListing>;
  setBible: (projectId: string, list: BibleEntry[]) => Promise<unknown>;
  setScenes: (projectId: string, list: SceneListing) => Promise<unknown>;
  forgetList: (kind: "bible" | "scenes", projectId: string) => Promise<unknown>;
}

const defaultDeps: RefreshDeps = {
  bible: (id) => api.bible(id),
  scenes: (id) => api.scenes(id),
  setBible: (id, list) => cache.setBible(id, list),
  setScenes: (id, list) => cache.setScenes(id, list),
  forgetList: (kind, id) => cache.forgetList(kind, id),
};

/**
 * After a confirmed capture, replace this device's saved Story Guide or scene list with a fresh
 * one, so an offline read later doesn't show an older list as if it held the capture. If the list
 * can't be fetched, the saved one is dropped instead. Never sends the capture again.
 */
export async function refreshAfterCapture(projectId: string, result: CaptureResult, deps: RefreshDeps = defaultDeps): Promise<CaptureCheck> {
  const list = result.kind === "note" ? "bible" : "scenes";
  let ids: string[];
  try {
    if (result.kind === "note") {
      const entries = await deps.bible(projectId);
      ids = entries.map((e) => e.id);
      await deps.setBible(projectId, entries).catch(() => deps.forgetList(list, projectId).catch(() => {}));
    } else {
      const listing = await deps.scenes(projectId);
      ids = listing.scenes.map((s) => s.id);
      await deps.setScenes(projectId, listing).catch(() => deps.forgetList(list, projectId).catch(() => {}));
    }
  } catch {
    await deps.forgetList(list, projectId).catch(() => {});
    return "unchecked";
  }
  return ids.includes(result.id) ? "present" : "missing";
}

/** What the writer has typed and chosen. */
export interface CaptureFields {
  projectId: string;
  kind: CaptureKind;
  title: string;
  text: string;
}

export type CaptureState =
  | { phase: "editing"; fields: CaptureFields; error?: string; field?: "project" | "title" | "text" }
  /** Sent, with no answer yet. The fields can't change under this capture id. */
  | { phase: "saving"; fields: CaptureFields; sent: SentCapture }
  /** No usable answer: maybe saved. Only the same capture can be sent again. */
  | { phase: "uncertain"; fields: CaptureFields; sent: SentCapture }
  | { phase: "saved"; fields: CaptureFields; sent: SentCapture; result: CaptureResult; check: CaptureCheck | "checking" };

export type CaptureAction =
  | { type: "edit"; patch: Partial<CaptureFields> }
  /** Send what's typed, as a new capture with this id. */
  | { type: "send"; captureId: string }
  /** Send the uncertain capture again, unchanged. */
  | { type: "retry" }
  | { type: "failed"; failure: CaptureFailure }
  | { type: "saved"; result: CaptureResult }
  | { type: "checked"; check: CaptureCheck }
  /** Start a new, empty capture in the same novel. */
  | { type: "another" };

export const emptyCapture = (): CaptureState => ({ phase: "editing", fields: { projectId: "", kind: "note", title: "", text: "" } });

export function captureReducer(state: CaptureState, action: CaptureAction): CaptureState {
  switch (action.type) {
    case "edit":
      return state.phase === "editing" ? { phase: "editing", fields: { ...state.fields, ...action.patch } } : state;
    case "send": {
      if (state.phase !== "editing") return state;
      const { fields } = state;
      if (!fields.projectId) return { phase: "editing", fields, error: "Choose a novel to save this in.", field: "project" };
      const problem = captureProblem(fields.kind, fields.title, fields.text);
      if (problem) return { phase: "editing", fields, error: problem.message, field: problem.field };
      return { phase: "saving", fields, sent: { captureId: action.captureId, ...fields } };
    }
    case "retry":
      return state.phase === "uncertain" ? { phase: "saving", fields: state.fields, sent: state.sent } : state;
    case "failed":
      if (state.phase !== "saving") return state;
      if (action.failure.saved === "unknown") return { phase: "uncertain", fields: state.fields, sent: state.sent };
      return { phase: "editing", fields: state.fields, error: action.failure.message, field: action.failure.field };
    case "saved":
      return state.phase === "saving" ? { phase: "saved", fields: state.fields, sent: state.sent, result: action.result, check: "checking" } : state;
    case "checked":
      return state.phase === "saved" ? { ...state, check: action.check } : state;
    case "another":
      return state.phase === "saved"
        ? { phase: "editing", fields: { projectId: state.fields.projectId, kind: state.fields.kind, title: "", text: "" } }
        : state;
  }
}

/** Whether closing now would lose text, or leave a capture the writer hasn't seen confirmed. */
export function closeWarning(state: CaptureState): string | null {
  if (state.phase === "saving" || state.phase === "uncertain") {
    return "Lantern hasn't confirmed this capture was saved. Close anyway? Check Story Guide or Scenes before capturing it again.";
  }
  if (state.phase === "editing" && (state.fields.title.trim() || state.fields.text.trim())) {
    return "Discard this capture? Its text isn't saved anywhere.";
  }
  return null;
}

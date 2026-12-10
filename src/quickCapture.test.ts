import { describe, expect, it, vi } from "vitest";
import { ApiError, INVALID_RESPONSE } from "./api";
import { captureFailure, captureReducer, closeWarning, emptyCapture, refreshAfterCapture, type CaptureState } from "./quickCapture";
import type { BibleEntry, SceneListing, SceneMeta } from "../shared/types";

const typed = (patch: Partial<{ projectId: string; kind: "note" | "scene"; title: string; text: string }>): CaptureState =>
  captureReducer(emptyCapture(), { type: "edit", patch });

describe("quick capture form steps", () => {
  it("never chooses a novel for the writer", () => {
    const state = captureReducer(typed({ title: "Idea" }), { type: "send", captureId: "id-1" });
    expect(state).toMatchObject({ phase: "editing", field: "project", error: "Choose a novel to save this in." });
  });

  it("applies the field rules before sending, keeping what was typed", () => {
    const long = "x".repeat(2_001);
    const state = captureReducer(typed({ projectId: "p", kind: "scene", title: "Storm", text: long }), { type: "send", captureId: "id-1" });
    expect(state).toMatchObject({ phase: "editing", field: "text", fields: { text: long } });
    expect(captureReducer(typed({ projectId: "p", title: "  [|] " }), { type: "send", captureId: "id-1" }))
      .toMatchObject({ phase: "editing", field: "title", error: "Give the note a title." });
  });

  it("sends exactly what was typed, with the new id, and locks the fields while it's out", () => {
    const text = "  Line one\n\nLine *two*  ";
    const saving = captureReducer(typed({ projectId: "p", kind: "scene", title: " Storm ", text }), { type: "send", captureId: "id-1" });
    expect(saving).toMatchObject({ phase: "saving", sent: { captureId: "id-1", projectId: "p", kind: "scene", title: " Storm ", text } });
    expect(captureReducer(saving, { type: "edit", patch: { text: "changed" } })).toBe(saving);
    expect(captureReducer(saving, { type: "send", captureId: "id-2" })).toBe(saving);
  });

  it("keeps the text and lets the writer edit after a refusal", () => {
    const saving = captureReducer(typed({ projectId: "p", title: "Mara" }), { type: "send", captureId: "id-1" });
    const refused = captureReducer(saving, { type: "failed", failure: { saved: "no", message: "“Mara” is already used. Choose another title.", field: "title" } });
    expect(refused).toMatchObject({ phase: "editing", field: "title", fields: { title: "Mara" } });
    const edited = captureReducer(refused, { type: "edit", patch: { title: "Mara's key" } });
    // A new attempt is a new capture.
    expect(captureReducer(edited, { type: "send", captureId: "id-2" })).toMatchObject({ phase: "saving", sent: { captureId: "id-2", title: "Mara's key" } });
  });

  it("after an uncertain result, only resends the same capture, and never edits under its id", () => {
    const saving = captureReducer(typed({ projectId: "p", title: "Idea", text: "Body" }), { type: "send", captureId: "id-1" });
    const uncertain = captureReducer(saving, { type: "failed", failure: { saved: "unknown", message: "?" } });
    expect(uncertain.phase).toBe("uncertain");
    expect(captureReducer(uncertain, { type: "edit", patch: { text: "Other" } })).toBe(uncertain);
    expect(captureReducer(uncertain, { type: "send", captureId: "id-2" })).toBe(uncertain);
    const retried = captureReducer(uncertain, { type: "retry" });
    expect(retried).toMatchObject({ phase: "saving" });
    expect(retried.phase === "saving" && retried.sent).toBe(saving.phase === "saving" && saving.sent);
  });

  it("shows Saved only once the server confirms, then starts an empty capture in the same novel", () => {
    const saving = captureReducer(typed({ projectId: "p", kind: "scene", title: "Idea" }), { type: "send", captureId: "id-1" });
    const saved = captureReducer(saving, { type: "saved", result: { kind: "scene", id: "s1" } });
    expect(saved).toMatchObject({ phase: "saved", check: "checking", result: { id: "s1" } });
    expect(captureReducer(saved, { type: "checked", check: "present" })).toMatchObject({ check: "present" });
    expect(captureReducer(saved, { type: "another" })).toEqual({ phase: "editing", fields: { projectId: "p", kind: "scene", title: "", text: "" } });
  });

  it("asks before closing over typed text or an unconfirmed capture", () => {
    expect(closeWarning(emptyCapture())).toBeNull();
    expect(closeWarning(typed({ text: "An idea" }))).toMatch(/Discard/);
    const saving = captureReducer(typed({ projectId: "p", title: "Idea" }), { type: "send", captureId: "id-1" });
    expect(closeWarning(saving)).toMatch(/Check Story Guide or Scenes/);
    expect(closeWarning(captureReducer(saving, { type: "saved", result: { kind: "note", id: "e" } }))).toBeNull();
  });
});

describe("what a failed capture means", () => {
  it("treats no answer, an unreadable answer or a gateway error as maybe saved", () => {
    expect(captureFailure(new TypeError("Failed to fetch")).saved).toBe("unknown");
    expect(captureFailure(new ApiError(201, "?", { code: INVALID_RESPONSE })).saved).toBe("unknown");
    expect(captureFailure(new ApiError(502, "Bad gateway", null)).saved).toBe("unknown");
    expect(captureFailure(new ApiError(500, "Server error", { error: "Server error" })).saved).toBe("unknown");
  });

  it("treats Lantern's own refusals as not saved, with what to do next", () => {
    expect(captureFailure(new ApiError(500, "Lantern couldn't save this capture, so nothing was added. Try again.", { code: "not_saved" })))
      .toEqual({ saved: "no", message: "Lantern couldn't save this capture, so nothing was added. Try again." });
    expect(captureFailure(new ApiError(409, "Taken. Choose another title.", { code: "name_taken", field: "title" })))
      .toEqual({ saved: "no", message: "Taken. Choose another title.", field: "title" });
    expect(captureFailure(new ApiError(401, "Unauthorized", null))).toMatchObject({ saved: "no", message: expect.stringMatching(/signed out/) });
    expect(captureFailure(new ApiError(404, "That novel isn't on the shelf. Choose another novel.", { code: "project_missing" })).saved).toBe("no");
  });
});

describe("refreshing saved lists after a capture", () => {
  const entry = { id: "e1" } as BibleEntry;
  const listing: SceneListing = { scenes: [{ id: "s1" } as SceneMeta], placeholders: [] };
  const deps = () => ({
    bible: vi.fn(async () => [entry]),
    scenes: vi.fn(async () => listing),
    setBible: vi.fn(async () => {}),
    setScenes: vi.fn(async () => {}),
    forgetList: vi.fn(async () => {}),
  });

  it("saves the fresh list on this device and says whether the capture is in it", async () => {
    const d = deps();
    expect(await refreshAfterCapture("p", { kind: "note", id: "e1" }, d)).toBe("present");
    expect(d.setBible).toHaveBeenCalledWith("p", [entry]);
    expect(await refreshAfterCapture("p", { kind: "scene", id: "gone" }, d)).toBe("missing");
    expect(d.setScenes).toHaveBeenCalledWith("p", listing);
  });

  it("drops the saved list when it can't be refreshed, and never sends the capture again", async () => {
    const d = deps();
    d.scenes.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    expect(await refreshAfterCapture("p", { kind: "scene", id: "s1" }, d)).toBe("unchecked");
    expect(d.forgetList).toHaveBeenCalledWith("scenes", "p");
    d.setBible.mockRejectedValueOnce(new Error("storage full"));
    expect(await refreshAfterCapture("p", { kind: "note", id: "e1" }, d)).toBe("present");
    expect(d.forgetList).toHaveBeenCalledWith("bible", "p");
  });
});

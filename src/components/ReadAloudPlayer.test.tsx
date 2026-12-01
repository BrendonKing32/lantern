import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ReadAloudPlayer } from "./ReadAloudPlayer";

describe("ReadAloudPlayer", () => {
  it("shows listening controls, note action, voice and speed settings", () => {
    const html = renderToStaticMarkup(createElement(ReadAloudPlayer, {
      state: "speaking",
      error: null,
      finished: false,
      followPaused: true,
      voices: [{ voiceURI: "voice", lang: "en-US", name: "Voice", localService: true } as SpeechSynthesisVoice],
      settings: { voiceURI: "voice", rate: 1 },
      selectedVoiceURI: "voice",
      onBack: vi.fn(),
      onPause: vi.fn(),
      onResume: vi.fn(),
      onForward: vi.fn(),
      onStop: vi.fn(),
      onFollow: vi.fn(),
      onSettings: vi.fn(),
      onAddNote: vi.fn(),
      editor: vi.fn(),
    }));
    expect(html).toContain('role="region" aria-label="Read aloud"');
    expect(html).toContain("Pause");
    expect(html).toContain("Forward");
    expect(html).toContain("Follow");
    expect(html).toContain("Add note");
    expect(html).toContain("Voice");
    expect(html).toContain("Speed 1.0×");
  });

  it("shows Finished without reopening active controls", () => {
    const html = renderToStaticMarkup(createElement(ReadAloudPlayer, {
      state: "idle",
      error: null,
      finished: true,
      followPaused: false,
      voices: [],
      settings: { voiceURI: null, rate: 1 },
      selectedVoiceURI: null,
      onBack: vi.fn(),
      onPause: vi.fn(),
      onResume: vi.fn(),
      onForward: vi.fn(),
      onStop: vi.fn(),
      onFollow: vi.fn(),
      onSettings: vi.fn(),
      onAddNote: vi.fn(),
      editor: vi.fn(),
    }));
    expect(html).toContain("Finished");
    expect(html).not.toContain("Resume");
  });
});

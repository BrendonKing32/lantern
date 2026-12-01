import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ReaderState } from "../readAloud";
import { ReadAloudPlayer, playerKey } from "./ReadAloudPlayer";

const daniel = { name: "Daniel", lang: "en-GB", voiceURI: "daniel", localService: true, default: false } as SpeechSynthesisVoice;
const google = { name: "Google UK English", lang: "en-GB", voiceURI: "google", localService: false, default: false } as SpeechSynthesisVoice;
const noop = () => {};

interface Over {
  error?: string | null;
  followPaused?: boolean;
  voices?: SpeechSynthesisVoice[];
  online?: boolean;
  hasOnline?: boolean;
}

function render(state: ReaderState, over: Over = {}) {
  const voices = over.voices ?? [daniel];
  return renderToStaticMarkup(
    <ReadAloudPlayer
      state={state} error={over.error ?? null} followPaused={over.followPaused ?? false}
      voices={voices} voice={voices[0] ?? null} rate={1.2} online={over.online ?? false} hasOnline={over.hasOnline ?? false}
      onBack={noop} onPause={noop} onResume={noop} onForward={noop} onStop={noop} onFollow={noop} onAddNote={noop} onLeave={noop}
      onVoice={noop} onRate={noop} onOnline={noop}
    />,
  );
}

describe("read aloud player", () => {
  it("shows the controls while reading", () => {
    const html = render("speaking");
    expect(html).toContain('role="region"');
    expect(html).toContain('aria-label="Read aloud"');
    expect(html).toContain(">Reading<");
    for (const label of ["Back", "Pause", "Forward", "Stop"]) expect(html).toContain(`aria-label="${label}"`);
    expect(html).not.toContain("Resume");
    expect(html).toContain("Daniel · British English");
    expect(html).toContain("Speed 1.2×");
    expect(html).toContain(">Add note</button>");
  });

  it("offers Resume when paused", () => {
    const html = render("paused");
    expect(html).toContain(">Paused<");
    expect(html).toContain('aria-label="Resume"');
    expect(html).not.toContain('aria-label="Pause"');
  });

  it("offers Follow only when the page stopped following", () => {
    expect(render("speaking")).not.toContain("Follow<");
    expect(render("speaking", { followPaused: true })).toContain("Follow<");
  });

  it("says when it has finished, and shows a voice failure", () => {
    expect(render("finished")).toContain(">Finished<");
    const failed = render("idle", { error: "Reading stopped: the speech voice failed." });
    expect(failed).toContain('role="alert"');
    expect(failed).toContain("the speech voice failed");
  });

  it("offers Online voices only when the browser has some, and says what they send", () => {
    expect(render("speaking")).not.toContain("Online voices");
    const off = render("speaking", { hasOnline: true });
    expect(off).toContain("Online voices");
    expect(off).not.toContain("checked");
    expect(off).toContain("your text never leaves it");
    const on = render("speaking", { hasOnline: true, online: true, voices: [daniel, google] });
    expect(on).toContain("checked");
    expect(on).toContain("Google UK English · British English · online");
    expect(on).toContain("send the text being read to your browser");
  });

  it("opens the voice menu when only online voices could read", () => {
    const html = render("idle", { voices: [], hasOnline: true, error: "This device has no speech voices of its own." });
    expect(html).toMatch(/<details class="read-aloud-voice" open/);
  });
});

describe("player keys", () => {
  const key = (k: string, over: Partial<KeyboardEvent> = {}) =>
    ({ key: k, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...over }) as KeyboardEvent;
  const button = { tagName: "BUTTON" };
  it("pauses or resumes on Space, moves on arrows, stops on Escape", () => {
    expect(playerKey(key(" "), button, false)).toBe("toggle");
    expect(playerKey(key("ArrowLeft"), button, false)).toBe("back");
    expect(playerKey(key("ArrowRight"), button, false)).toBe("forward");
    expect(playerKey(key("Escape"), button, false)).toBe("stop");
  });
  it("closes the voice menu before stopping", () => {
    expect(playerKey(key("Escape"), { tagName: "SELECT" }, true)).toBe("close-voice");
  });
  it("leaves keys in the voice list and speed slider, and modified keys, alone", () => {
    expect(playerKey(key("ArrowLeft"), { tagName: "INPUT" }, true)).toBeNull();
    expect(playerKey(key(" "), { tagName: "SELECT" }, true)).toBeNull();
    expect(playerKey(key("ArrowLeft", { altKey: true }), button, false)).toBeNull();
    expect(playerKey(key("a"), button, false)).toBeNull();
  });
});

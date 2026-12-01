import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ReaderState } from "../readAloud";
import { ReadAloudPlayer } from "./ReadAloudPlayer";

const daniel = { name: "Daniel", lang: "en-GB", voiceURI: "daniel", localService: true, default: false } as SpeechSynthesisVoice;
const noop = () => {};

function render(state: ReaderState, over: { error?: string | null; followPaused?: boolean } = {}) {
  return renderToStaticMarkup(
    <ReadAloudPlayer
      state={state} error={over.error ?? null} followPaused={over.followPaused ?? false}
      voices={[daniel]} voice={daniel} rate={1.2}
      onBack={noop} onPause={noop} onResume={noop} onForward={noop} onStop={noop} onFollow={noop} onVoice={noop} onRate={noop}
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
});

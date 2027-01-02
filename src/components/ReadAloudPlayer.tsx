import type { KeyboardEvent, Ref } from "react";
import type { ReaderState } from "../readAloud";
import { MAX_RATE, MIN_RATE, voiceLabel } from "../readAloudSettings";

interface Props {
  ref?: Ref<HTMLDivElement>;
  state: ReaderState;
  /** Said in place of the state: the chapter coming next, the end of the book, or how to go on. */
  status?: string | null;
  /** Which chapter is being read, when reading carries on through the book. */
  place?: string | null;
  /** Open the next chapter and go on, when reading waits for the writer to ask. */
  onNext?: (() => void) | null;
  /** **Carry on to the next chapter** is on. */
  carryOn: boolean;
  onCarryOn: (on: boolean) => void;
  error: string | null;
  /** The page stopped following because the writer scrolled away. */
  followPaused: boolean;
  voices: SpeechSynthesisVoice[];
  voice: SpeechSynthesisVoice | null;
  rate: number;
  /** **Online voices** is on: voices that send the text to the browser's speech service may be used. */
  online: boolean;
  /** The browser has online voices, so the setting is worth offering. */
  hasOnline: boolean;
  onBack: () => void;
  onPause: () => void;
  onResume: () => void;
  onForward: () => void;
  onStop: () => void;
  onFollow: () => void;
  /** Pause and open a new note on the sentence being read. */
  onAddNote: () => void;
  /** Put focus back on the page. */
  onLeave: () => void;
  onVoice: (voiceURI: string) => void;
  onRate: (rate: number) => void;
  onOnline: (on: boolean) => void;
}

export type PlayerKey = "toggle" | "back" | "forward" | "stop" | "close-voice" | null;

/**
 * What a key does while focus is in the player: Space pauses or resumes,
 * ← and → go back and forward, Escape stops (or first closes the voice menu).
 * Keys typed into the voice list and speed slider are left to them.
 */
export function playerKey(
  e: Pick<KeyboardEvent, "key" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey">,
  target: { tagName: string } | null,
  voiceOpen: boolean,
): PlayerKey {
  if (e.altKey || e.ctrlKey || e.metaKey) return null;
  if (e.key === "Escape") return voiceOpen ? "close-voice" : "stop";
  const tag = target?.tagName;
  if (tag === "SELECT" || tag === "INPUT") return null;
  if (e.key === " " || e.key === "Spacebar") return "toggle";
  if (e.key === "ArrowLeft") return "back";
  if (e.key === "ArrowRight") return "forward";
  return null;
}

const STATE_TEXT: Record<ReaderState, string> = { idle: "", speaking: "Reading", paused: "Paused", finished: "Finished" };

/** Text-style glyphs (U+FE0E), so no platform draws them as emoji. */
const glyph = (g: string) => <span className="read-aloud-glyph" aria-hidden="true">{g}{"︎"}</span>;

/** The controls shown while the chapter is read aloud. */
export function ReadAloudPlayer({
  ref, state, status, place, onNext, carryOn, onCarryOn, error, followPaused, voices, voice, rate, online, hasOnline,
  onBack, onPause, onResume, onForward, onStop, onFollow, onAddNote, onLeave, onVoice, onRate, onOnline,
}: Props) {
  const reading = state === "speaking" || state === "paused";
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const voiceMenu = e.currentTarget.querySelector<HTMLDetailsElement>(".read-aloud-voice");
    const action = playerKey(e, e.target as HTMLElement, Boolean(voiceMenu?.open));
    if (!action) return;
    // Handled here: Space shouldn't also press the focused button, nor Escape leave focus mode.
    e.preventDefault();
    if (action === "close-voice") {
      voiceMenu!.open = false;
      voiceMenu!.querySelector("summary")?.focus();
    } else if (action === "stop") {
      onStop();
      onLeave();
    } else if (!reading) {
      return;
    } else if (action === "toggle") {
      if (state === "paused") onResume();
      else onPause();
    } else if (action === "back") {
      onBack();
    } else {
      onForward();
    }
  };
  return (
    <div
      ref={ref}
      tabIndex={-1}
      className="read-aloud"
      role="region"
      aria-label="Read aloud"
      aria-keyshortcuts="Space ArrowLeft ArrowRight Escape"
      onKeyDown={onKeyDown}
      // Space presses a button on key up; it was handled on key down.
      onKeyUp={(e) => { if (e.key === " " && playerKey(e, e.target as HTMLElement, false)) e.preventDefault(); }}
    >
      {error ? (
        <p className="read-aloud-error" role="alert">{error}</p>
      ) : (
        <span className="read-aloud-state" aria-live="polite">{status ?? STATE_TEXT[state]}</span>
      )}
      {place && <span className="read-aloud-place">{place}</span>}
      <div className="read-aloud-controls">
        <button className="btn btn-quiet" disabled={!reading} aria-label="Back" title="Previous sentence" onClick={onBack}>
          {glyph("⏮")}<span className="read-aloud-label">Back</span>
        </button>
        {state === "paused" ? (
          <button className="btn btn-quiet" aria-label="Resume" onClick={onResume}>
            {glyph("▶")}<span className="read-aloud-label">Resume</span>
          </button>
        ) : (
          <button className="btn btn-quiet" disabled={!reading} aria-label="Pause" onClick={onPause}>
            {glyph("⏸")}<span className="read-aloud-label">Pause</span>
          </button>
        )}
        <button className="btn btn-quiet" disabled={!reading} aria-label="Forward" title="Next sentence" onClick={onForward}>
          {glyph("⏭")}<span className="read-aloud-label">Forward</span>
        </button>
        <button className="btn btn-quiet" aria-label="Stop" onClick={onStop}>
          {glyph("■")}<span className="read-aloud-label">Stop</span>
        </button>
        <button className="btn btn-quiet" disabled={!reading} title="Pause and add a note on the sentence being read (Ctrl+Alt+M)" onClick={onAddNote}>
          Add note
        </button>
        {onNext && <button className="btn btn-quiet" onClick={onNext}>Next chapter</button>}
        {followPaused && reading && (
          <button className="btn btn-quiet" title="Bring the sentence being read back into view" onClick={onFollow}>
            Follow
          </button>
        )}
      </div>
      <details className="read-aloud-voice" open={voices.length === 0 && hasOnline ? true : undefined}>
        <summary className="btn btn-quiet">Voice</summary>
        <div className="read-aloud-voice-menu">
          <label>
            <span>Voice</span>
            <select
              className="theme-picker"
              value={voice?.voiceURI ?? ""}
              disabled={voices.length === 0}
              onChange={(e) => onVoice(e.target.value)}
            >
              {voices.map((v) => (
                <option key={v.voiceURI} value={v.voiceURI}>{voiceLabel(v)}</option>
              ))}
            </select>
          </label>
          <label>
            <span>Speed {rate.toFixed(1)}×</span>
            <input
              type="range"
              min={MIN_RATE}
              max={MAX_RATE}
              step={0.1}
              value={rate}
              onChange={(e) => onRate(Number(e.target.value))}
            />
          </label>
          <label className="read-aloud-choice">
            <input type="checkbox" checked={carryOn} onChange={(e) => onCarryOn(e.target.checked)} />
            <span>Carry on to the next chapter</span>
          </label>
          {hasOnline && (
            <label className="read-aloud-choice">
              <input type="checkbox" checked={online} onChange={(e) => onOnline(e.target.checked)} />
              <span>Online voices</span>
            </label>
          )}
          <p className="read-aloud-hint">
            {online
              ? "Online voices often sound more natural, but they send the text being read to your browser's speech service (Google, Microsoft or Apple) and need a connection. Kept on this device."
              : "Only voices on this device are used, so your text never leaves it. Kept on this device."}
          </p>
        </div>
      </details>
    </div>
  );
}

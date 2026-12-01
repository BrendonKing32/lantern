import type { KeyboardEvent } from "react";
import type { ReaderState, VoiceSettings } from "../readAloud";
import { voiceLabel } from "../readAloudSettings";

interface Props {
  state: ReaderState;
  error: string | null;
  finished: boolean;
  followPaused: boolean;
  voices: SpeechSynthesisVoice[];
  settings: VoiceSettings;
  selectedVoiceURI: string | null;
  onBack: () => void;
  onPause: () => void;
  onResume: () => void;
  onForward: () => void;
  onStop: () => void;
  onFollow: () => void;
  onSettings: (settings: VoiceSettings) => void;
  onAddNote: () => void;
  editor: () => void;
}

export function ReadAloudPlayer({
  state,
  error,
  finished,
  followPaused,
  voices,
  settings,
  selectedVoiceURI,
  onBack,
  onPause,
  onResume,
  onForward,
  onStop,
  onFollow,
  onSettings,
  onAddNote,
  editor,
}: Props) {
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement) return;
    if (event.key === " ") {
      event.preventDefault();
      state === "speaking" ? onPause() : onResume();
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      onBack();
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      onForward();
    } else if (event.key === "Escape") {
      event.preventDefault();
      onStop();
      editor();
    }
  };
  return (
    <div className="read-aloud-player" role="region" aria-label="Read aloud" tabIndex={-1} onKeyDown={onKeyDown}>
      <span className="read-aloud-status" aria-live="polite">
        {error ?? (finished ? "Finished" : state === "paused" ? "Paused" : "Reading")}
      </span>
      {(state !== "idle" || error) && (
        <>
          {state !== "idle" && <>
            <button className="btn btn-quiet" onClick={onBack}>Back</button>
            {state === "speaking"
              ? <button className="btn btn-quiet" onClick={onPause}>Pause</button>
              : <button className="btn btn-quiet" onClick={onResume}>Resume</button>}
            <button className="btn btn-quiet" onClick={onForward}>Forward</button>
          </>}
          <button className="btn btn-quiet" onClick={onStop}>Stop</button>
          {state !== "idle" && followPaused && <button className="btn btn-quiet" onClick={onFollow}>Follow</button>}
          {state !== "idle" && <button className="btn btn-quiet" onClick={onAddNote}>Add note</button>}
          {state !== "idle" && <details className="read-aloud-voice">
            <summary className="btn btn-quiet">Voice</summary>
            <div className="read-aloud-popover">
              <label>
                Voice
                <select
                  aria-label="Voice"
                  value={selectedVoiceURI ?? ""}
                  onChange={(event) => onSettings({ ...settings, voiceURI: event.target.value || null })}
                >
                  {voices.map((voice) => <option key={voice.voiceURI} value={voice.voiceURI}>{voiceLabel(voice)}</option>)}
                </select>
              </label>
              <label>
                <span>Speed {settings.rate.toFixed(1)}×</span>
                <input
                  aria-label={`Speed ${settings.rate.toFixed(1)}×`}
                  type="range"
                  min="0.5"
                  max="2"
                  step="0.1"
                  value={settings.rate}
                  onChange={(event) => onSettings({ ...settings, rate: Number(event.target.value) })}
                />
              </label>
            </div>
          </details>}
        </>
      )}
    </div>
  );
}

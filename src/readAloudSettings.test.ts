import { afterEach, describe, expect, it, vi } from "vitest";
import {
  VOICE_WAIT, chooseVoice, clampRate, createVoiceStore, localVoices, readAloudUnavailable, readVoiceSettings, saveVoiceSettings, voiceLabel,
} from "./readAloudSettings";

const voice = (name: string, lang: string, over: Partial<SpeechSynthesisVoice> = {}) =>
  ({ name, lang, voiceURI: name, localService: true, default: false, ...over }) as SpeechSynthesisVoice;

function storage(): Storage {
  const data = new Map<string, string>();
  return {
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, String(v)),
    removeItem: (k) => void data.delete(k),
    clear: () => data.clear(),
    key: () => null,
    get length() { return data.size; },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("voice settings", () => {
  it("keeps the voice and speed on this device", () => {
    vi.stubGlobal("localStorage", storage());
    expect(readVoiceSettings()).toEqual({ voiceURI: null, rate: 1 });
    saveVoiceSettings({ voiceURI: "Daniel", rate: 1.25 });
    expect(readVoiceSettings()).toEqual({ voiceURI: "Daniel", rate: 1.3 });
    saveVoiceSettings({ voiceURI: null, rate: 9 });
    expect(readVoiceSettings()).toEqual({ voiceURI: null, rate: 2 });
  });

  it("carries on when storage is unavailable", () => {
    vi.stubGlobal("localStorage", { getItem: () => { throw new Error("no"); }, setItem: () => { throw new Error("no"); } });
    expect(readVoiceSettings()).toEqual({ voiceURI: null, rate: 1 });
    expect(() => saveVoiceSettings({ voiceURI: "x", rate: 1 })).not.toThrow();
  });

  it("clamps speed to 0.5–2 in tenths", () => {
    expect(clampRate(0.1)).toBe(0.5);
    expect(clampRate(1.04)).toBe(1);
    expect(clampRate(3)).toBe(2);
    expect(clampRate(Number.NaN)).toBe(1);
  });
});

describe("voices", () => {
  const google = voice("Google UK English", "en-GB", { localService: false, default: true });
  const daniel = voice("Daniel", "en-GB");
  const samantha = voice("Samantha", "en-US");
  const amelie = voice("Amélie", "fr-CA");

  it("lists only voices that run on the device, English first", () => {
    expect(localVoices({ getVoices: () => [amelie, google, samantha, daniel] })).toEqual([daniel, samantha, amelie]);
  });

  it("chooses the saved voice, then the default, the novel's English, any English, any voice", () => {
    const local = [amelie, daniel, samantha];
    expect(chooseVoice(local, { voiceURI: "Samantha", rate: 1 }, "british")).toBe(samantha);
    expect(chooseVoice(local, { voiceURI: "Google UK English", rate: 1 }, "british")).toBe(daniel);
    expect(chooseVoice(local, { voiceURI: null, rate: 1 }, "american")).toBe(samantha);
    expect(chooseVoice([amelie, { ...samantha, default: true } as SpeechSynthesisVoice, daniel], { voiceURI: null, rate: 1 }, "british")?.name).toBe("Samantha");
    expect(chooseVoice([amelie, voice("Karen", "en-AU")], { voiceURI: null, rate: 1 }, "british")!.name).toBe("Karen");
    expect(chooseVoice([amelie], { voiceURI: null, rate: 1 }, "british")).toBe(amelie);
    expect(chooseVoice([], { voiceURI: null, rate: 1 }, "british")).toBeNull();
  });

  it("labels a voice with its language", () => {
    expect(voiceLabel(daniel)).toBe("Daniel · British English");
  });

  it("waits for voices to arrive before counting the list as empty", () => {
    vi.useFakeTimers();
    let voices: SpeechSynthesisVoice[] = [];
    let onChange = () => {};
    const store = createVoiceStore({
      getVoices: () => voices,
      addEventListener: ((_: string, f: () => void) => { onChange = f; }) as SpeechSynthesis["addEventListener"],
      removeEventListener: () => {},
    });
    const seen = vi.fn();
    store.subscribe(seen);
    expect(store.get()).toEqual({ supported: true, voices: [], ready: false });
    expect(readAloudUnavailable(store.get())).toBe("Loading this device's speech voices…");
    voices = [google, daniel];
    onChange();
    expect(store.get()).toEqual({ supported: true, voices: [daniel], ready: true });
    expect(readAloudUnavailable(store.get())).toBeNull();
    expect(seen).toHaveBeenCalled();
  });

  it("says why when there are no local voices or no speech at all", () => {
    vi.useFakeTimers();
    const store = createVoiceStore({ getVoices: () => [google], addEventListener: () => {}, removeEventListener: () => {} });
    store.get();
    vi.advanceTimersByTime(VOICE_WAIT);
    expect(readAloudUnavailable(store.get())).toBe("This browser has no speech voices on this device.");
    expect(readAloudUnavailable(createVoiceStore(undefined).get())).toBe("This browser can't read aloud.");
  });
});

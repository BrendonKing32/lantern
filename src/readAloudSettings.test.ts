import { afterEach, describe, expect, it, vi } from "vitest";
import {
  VOICE_WAIT, chooseVoice, clampRate, createOnlineSetting, createVoiceStore, localVoices, readAloudUnavailable, readVoiceSettings,
  saveVoiceSettings, sortVoices, usableVoices, voiceLabel,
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

  it("labels a voice with its language, and says when it's online", () => {
    expect(voiceLabel(daniel)).toBe("Daniel · British English");
    expect(voiceLabel(google)).toBe("Google UK English · British English · online");
  });

  it("offers online voices only when they are turned on, after the device's own", () => {
    const all = sortVoices([amelie, google, samantha, daniel]);
    expect(all).toEqual([daniel, samantha, amelie, google]);
    expect(usableVoices(all, false)).toEqual([daniel, samantha, amelie]);
    expect(usableVoices(all, true)).toEqual(all);
  });

  it("prefers a voice on the device unless an online one was chosen", () => {
    const all = usableVoices(sortVoices([amelie, google, daniel]), true);
    expect(chooseVoice(all, { voiceURI: null, rate: 1 }, "british")).toBe(daniel);
    expect(chooseVoice(all, { voiceURI: "Google UK English", rate: 1 }, "british")).toBe(google);
    expect(chooseVoice([google], { voiceURI: null, rate: 1 }, "american")).toBe(google);
    expect(chooseVoice(usableVoices([google], false), { voiceURI: "Google UK English", rate: 1 }, "british")).toBeNull();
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
    expect(store.get()).toEqual({ supported: true, voices: [daniel, google], ready: true });
    expect(readAloudUnavailable(store.get())).toBeNull();
    expect(seen).toHaveBeenCalled();
  });

  it("says why when there are no voices or no speech at all", () => {
    vi.useFakeTimers();
    const onlineOnly = createVoiceStore({ getVoices: () => [google], addEventListener: () => {}, removeEventListener: () => {} });
    expect(readAloudUnavailable(onlineOnly.get())).toBeNull();
    const store = createVoiceStore({ getVoices: () => [], addEventListener: () => {}, removeEventListener: () => {} });
    store.get();
    vi.advanceTimersByTime(VOICE_WAIT);
    expect(readAloudUnavailable(store.get())).toBe("This browser has no speech voices.");
    expect(readAloudUnavailable(createVoiceStore(undefined).get())).toBe("This browser can't read aloud.");
  });
});

describe("online voices setting", () => {
  it("is off until turned on, and is kept on this device", () => {
    vi.stubGlobal("localStorage", storage());
    const setting = createOnlineSetting();
    const seen = vi.fn();
    setting.subscribe(seen);
    expect(setting.get()).toBe(false);
    setting.set(true);
    expect(setting.get()).toBe(true);
    expect(seen).toHaveBeenCalledTimes(1);
    expect(createOnlineSetting().get()).toBe(true);
    setting.set(false);
    expect(createOnlineSetting().get()).toBe(false);
  });

  it("keeps each choice apart", () => {
    vi.stubGlobal("localStorage", storage());
    createOnlineSetting("lantern:readAloud:carryOn").set(true);
    expect(createOnlineSetting("lantern:readAloud:carryOn").get()).toBe(true);
    expect(createOnlineSetting().get()).toBe(false);
  });

  it("carries on when storage is unavailable", () => {
    vi.stubGlobal("localStorage", { getItem: () => { throw new Error("no"); }, setItem: () => { throw new Error("no"); } });
    const setting = createOnlineSetting();
    expect(setting.get()).toBe(false);
    expect(() => setting.set(true)).not.toThrow();
    expect(setting.get()).toBe(true);
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import { chooseVoice, clampRate, localVoices, readVoiceSettings, saveVoiceSettings } from "./readAloudSettings";

function storage(values = new Map<string, string>()): Storage {
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, String(value)),
    removeItem: (key) => void values.delete(key),
    clear: () => values.clear(),
    key: () => null,
    get length() { return values.size; },
  };
}

const voice = (voiceURI: string, lang: string, localService = true, isDefault = false) =>
  ({ voiceURI, lang, localService, default: isDefault, name: voiceURI } as SpeechSynthesisVoice);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("voice settings", () => {
  it("clamps rates and survives unavailable storage", () => {
    const data = new Map<string, string>();
    vi.stubGlobal("localStorage", storage(data));
    saveVoiceSettings({ voiceURI: "local", rate: 3 });
    expect(readVoiceSettings()).toEqual({ voiceURI: "local", rate: 2 });
    expect(clampRate(0.54)).toBe(0.5);

    vi.stubGlobal("localStorage", {
      getItem: () => { throw new Error("storage disabled"); },
      setItem: () => { throw new Error("storage disabled"); },
      removeItem: () => { throw new Error("storage disabled"); },
    });
    expect(readVoiceSettings()).toEqual({ voiceURI: null, rate: 1 });
    expect(() => saveVoiceSettings({ voiceURI: null, rate: 1 })).not.toThrow();
  });

  it("offers only local voices and chooses saved, default, dialect, then English", () => {
    const remote = voice("remote", "en-US", false, true);
    const french = voice("french", "fr-FR");
    const british = voice("british", "en-GB");
    const american = voice("american", "en-US");
    const voices = localVoices({ getVoices: () => [remote, french, british, american] } as SpeechSynthesis);
    expect(voices).toEqual([british, american, french]);
    expect(chooseVoice(voices, { voiceURI: "british", rate: 1 }, "american")).toBe(british);
    expect(chooseVoice([french, british], { voiceURI: null, rate: 1 }, "american")).toBe(british);
    expect(chooseVoice([french, american], { voiceURI: null, rate: 1 }, "british")).toBe(american);
    expect(chooseVoice([french], { voiceURI: null, rate: 1 }, "american")).toBe(french);
    expect(chooseVoice([], { voiceURI: null, rate: 1 }, "american")).toBeNull();
  });

  it("uses a local default voice before the novel dialect", () => {
    const defaultVoice = voice("default", "en-GB", true, true);
    const dialectVoice = voice("dialect", "en-US");
    expect(chooseVoice([dialectVoice, defaultVoice], { voiceURI: null, rate: 1 }, "american")).toBe(defaultVoice);
  });
});

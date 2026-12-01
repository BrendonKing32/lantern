import type { Dialect } from "../shared/types";

/**
 * Read aloud's voice and speed, kept on this device only, and the speech
 * voices this device has. Only voices that run on the device are offered:
 * a voice with localService false sends the text to a server.
 */

export interface VoiceSettings {
  voiceURI: string | null;
  rate: number;
}

const VOICE_KEY = "lantern:readAloud:voice";
const RATE_KEY = "lantern:readAloud:rate";
export const MIN_RATE = 0.5;
export const MAX_RATE = 2;

export function clampRate(rate: number): number {
  if (!Number.isFinite(rate)) return 1;
  return Math.round(Math.min(MAX_RATE, Math.max(MIN_RATE, rate)) * 10) / 10;
}

export function readVoiceSettings(): VoiceSettings {
  try {
    const rate = localStorage.getItem(RATE_KEY);
    return { voiceURI: localStorage.getItem(VOICE_KEY) || null, rate: rate === null ? 1 : clampRate(Number(rate)) };
  } catch {
    return { voiceURI: null, rate: 1 };
  }
}

export function saveVoiceSettings(s: VoiceSettings): void {
  try {
    if (s.voiceURI) localStorage.setItem(VOICE_KEY, s.voiceURI);
    else localStorage.removeItem(VOICE_KEY);
    localStorage.setItem(RATE_KEY, String(clampRate(s.rate)));
  } catch {
    // Storage can be unavailable (private windows); the setting lasts for this page.
  }
}

const isEnglish = (v: SpeechSynthesisVoice) => v.lang.toLowerCase().startsWith("en");

/** Voices that run on this device, English first, then by language and name. */
export function localVoices(synth: Pick<SpeechSynthesis, "getVoices">): SpeechSynthesisVoice[] {
  return synth
    .getVoices()
    .filter((v) => v.localService)
    .sort((a, b) => Number(isEnglish(b)) - Number(isEnglish(a)) || a.lang.localeCompare(b.lang) || a.name.localeCompare(b.name));
}

const DIALECT_LANG: Record<Dialect, string> = { american: "en-us", british: "en-gb" };
const langOf = (v: SpeechSynthesisVoice) => v.lang.toLowerCase().replace("_", "-");

/**
 * The voice to read with: the saved one if it's still here, the browser's
 * default, one matching the novel's English, any English voice, any voice.
 * Only ever one from `voices` (local voices).
 */
export function chooseVoice(voices: SpeechSynthesisVoice[], s: VoiceSettings, dialect: Dialect): SpeechSynthesisVoice | null {
  return (
    voices.find((v) => v.voiceURI === s.voiceURI) ??
    voices.find((v) => v.default) ??
    voices.find((v) => langOf(v) === DIALECT_LANG[dialect]) ??
    voices.find(isEnglish) ??
    voices[0] ??
    null
  );
}

/** "Daniel · English (United Kingdom)". */
export function voiceLabel(v: SpeechSynthesisVoice): string {
  let language = v.lang;
  try {
    language = new Intl.DisplayNames(["en"], { type: "language" }).of(v.lang.replace("_", "-")) ?? v.lang;
  } catch {
    // An unusual tag: show it as it is.
  }
  return language ? `${v.name} · ${language}` : v.name;
}

// ---------- the voices this device has ----------

export interface VoiceList {
  /** The browser can speak at all. */
  supported: boolean;
  /** Local voices; may arrive a moment after the page loads. */
  voices: SpeechSynthesisVoice[];
  /** False while the list is still empty and may yet fill. */
  ready: boolean;
}

/** How long an empty list may be waited for before it counts as empty. */
export const VOICE_WAIT = 2000;

type SynthLike = Pick<SpeechSynthesis, "getVoices" | "addEventListener" | "removeEventListener">;

/** A store of local voices for useSyncExternalStore, filled as the browser reports them. */
export function createVoiceStore(synth: SynthLike | undefined): {
  get: () => VoiceList;
  subscribe: (listener: () => void) => () => void;
} {
  if (!synth) {
    const none: VoiceList = { supported: false, voices: [], ready: true };
    return { get: () => none, subscribe: () => () => {} };
  }
  const listeners = new Set<() => void>();
  let list: VoiceList = { supported: true, voices: [], ready: false };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const refresh = () => {
    const voices = localVoices(synth);
    const ready = voices.length > 0 || list.ready;
    const same = voices.length === list.voices.length && voices.every((v, i) => v === list.voices[i]);
    if (same && ready === list.ready) return;
    list = { supported: true, voices, ready };
    for (const listener of listeners) listener();
  };
  let started = false;
  const begin = () => {
    if (started) return;
    started = true;
    synth.addEventListener("voiceschanged", refresh);
    refresh();
    timer = setTimeout(() => {
      if (list.ready) return;
      list = { ...list, ready: true };
      for (const listener of listeners) listener();
    }, VOICE_WAIT);
  };
  return {
    get: () => {
      begin();
      return list;
    },
    subscribe: (listener) => {
      begin();
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && timer !== undefined && list.ready) clearTimeout(timer);
      };
    },
  };
}

/** This browser's voices, shared by the menu and the player. */
export const deviceVoices = createVoiceStore(typeof window !== "undefined" && "speechSynthesis" in window ? window.speechSynthesis : undefined);

/** Why **Read aloud** can't be used here, or null when it can. */
export function readAloudUnavailable(list: VoiceList): string | null {
  if (!list.supported) return "This browser can't read aloud.";
  if (!list.ready) return "Loading this device's speech voices…";
  if (list.voices.length === 0) return "This browser has no speech voices on this device.";
  return null;
}

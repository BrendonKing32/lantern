import type { Dialect } from "../shared/types";

/**
 * Read aloud's voice and speed, kept on this device only, and the speech
 * voices this browser has. Only voices that run on the device are offered,
 * unless the writer turns on **Online voices**: a voice with localService
 * false sends the text to the browser's speech service.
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

// ---------- choices that are off unless the writer turns them on ----------

const ONLINE_KEY = "lantern:readAloud:online";
const CARRY_ON_KEY = "lantern:readAloud:carryOn";

/** Whether a choice (**Online voices**, unless another key is given) is on, kept on this device, for useSyncExternalStore. */
export function createOnlineSetting(key = ONLINE_KEY): {
  get: () => boolean;
  set: (on: boolean) => void;
  subscribe: (listener: () => void) => () => void;
} {
  const listeners = new Set<() => void>();
  let on: boolean | undefined;
  const read = () => {
    try {
      return localStorage.getItem(key) === "1";
    } catch {
      return false;
    }
  };
  return {
    get: () => (on ??= read()),
    set: (next) => {
      on = next;
      try {
        if (next) localStorage.setItem(key, "1");
        else localStorage.removeItem(key);
      } catch {
        // Storage can be unavailable (private windows); the setting lasts for this page.
      }
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

/** This device's **Online voices** setting, shared by the menu and the player. */
export const onlineVoices = createOnlineSetting();

/** This device's **Carry on to the next chapter** setting. */
export const carryOn = createOnlineSetting(CARRY_ON_KEY);

/** Shown when reading is asked for but no voice may be used. */
export const NO_LOCAL_VOICE =
  "This device has no speech voices of its own. Turn on Online voices under Voice to use the browser's online voices, which send the text to its speech service.";

const isEnglish = (v: SpeechSynthesisVoice) => v.lang.toLowerCase().startsWith("en");

/** Voices on this device first, then English first, then by language and name. */
export function sortVoices(voices: readonly SpeechSynthesisVoice[]): SpeechSynthesisVoice[] {
  return [...voices].sort(
    (a, b) =>
      Number(b.localService) - Number(a.localService) ||
      Number(isEnglish(b)) - Number(isEnglish(a)) ||
      a.lang.localeCompare(b.lang) ||
      a.name.localeCompare(b.name),
  );
}

/** Voices that run on this device, English first, then by language and name. */
export function localVoices(synth: Pick<SpeechSynthesis, "getVoices">): SpeechSynthesisVoice[] {
  return sortVoices(synth.getVoices().filter((v) => v.localService));
}

/** The voices Read aloud may use: local ones, plus online ones when the writer allows them. */
export function usableVoices(voices: readonly SpeechSynthesisVoice[], online: boolean): SpeechSynthesisVoice[] {
  return voices.filter((v) => online || v.localService);
}

const DIALECT_LANG: Record<Dialect, string> = { american: "en-us", british: "en-gb" };
const langOf = (v: SpeechSynthesisVoice) => v.lang.toLowerCase().replace("_", "-");

/**
 * The voice to read with: the saved one if it's still here, the browser's
 * default, one matching the novel's English, any English voice, any voice.
 * Only ever one from `voices` (the usable voices). Without a saved voice,
 * a voice on this device is preferred over an online one.
 */
export function chooseVoice(voices: SpeechSynthesisVoice[], s: VoiceSettings, dialect: Dialect): SpeechSynthesisVoice | null {
  const pick = (list: SpeechSynthesisVoice[]) =>
    list.find((v) => v.default) ??
    list.find((v) => langOf(v) === DIALECT_LANG[dialect]) ??
    list.find(isEnglish) ??
    list[0];
  return (
    voices.find((v) => v.voiceURI === s.voiceURI) ??
    pick(voices.filter((v) => v.localService)) ??
    pick(voices) ??
    null
  );
}

/** "Daniel · British English", or "Google UK English · British English · online". */
export function voiceLabel(v: SpeechSynthesisVoice): string {
  let language = v.lang;
  try {
    language = new Intl.DisplayNames(["en"], { type: "language" }).of(v.lang.replace("_", "-")) ?? v.lang;
  } catch {
    // An unusual tag: show it as it is.
  }
  const label = language ? `${v.name} · ${language}` : v.name;
  return v.localService ? label : `${label} · online`;
}

// ---------- the voices this browser has ----------

export interface VoiceList {
  /** The browser can speak at all. */
  supported: boolean;
  /** Every voice, local ones first; may arrive a moment after the page loads. */
  voices: SpeechSynthesisVoice[];
  /** False while the list is still empty and may yet fill. */
  ready: boolean;
}

/** How long an empty list may be waited for before it counts as empty. */
export const VOICE_WAIT = 2000;

type SynthLike = Pick<SpeechSynthesis, "getVoices" | "addEventListener" | "removeEventListener">;

/** A store of the browser's voices for useSyncExternalStore, filled as the browser reports them. */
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
    const voices = sortVoices(synth.getVoices());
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

/**
 * Why **Read aloud** can't be used here, or null when it can. A browser with
 * only online voices can: the player then offers **Online voices**.
 */
export function readAloudUnavailable(list: VoiceList): string | null {
  if (!list.supported) return "This browser can't read aloud.";
  if (!list.ready) return "Loading this device's speech voices…";
  if (list.voices.length === 0) return "This browser has no speech voices.";
  return null;
}

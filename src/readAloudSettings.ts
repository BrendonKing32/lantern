import type { Dialect } from "../shared/types";
import type { VoiceSettings } from "./readAloud";

const VOICE_KEY = "lantern:readAloud:voice";
const RATE_KEY = "lantern:readAloud:rate";

export function clampRate(rate: number): number {
  if (!Number.isFinite(rate)) return 1;
  return Math.round(Math.max(0.5, Math.min(2, rate)) * 10) / 10;
}

export function readVoiceSettings(): VoiceSettings {
  try {
    const voiceURI = localStorage.getItem(VOICE_KEY);
    const rate = Number(localStorage.getItem(RATE_KEY));
    return {
      voiceURI: voiceURI || null,
      rate: Number.isFinite(rate) && rate > 0 ? clampRate(rate) : 1,
    };
  } catch {
    return { voiceURI: null, rate: 1 };
  }
}

export function saveVoiceSettings(settings: VoiceSettings): void {
  try {
    if (settings.voiceURI) localStorage.setItem(VOICE_KEY, settings.voiceURI);
    else localStorage.removeItem(VOICE_KEY);
    localStorage.setItem(RATE_KEY, String(clampRate(settings.rate)));
  } catch {
    // Voice settings are a per-device convenience.
  }
}

export function localVoices(synth: SpeechSynthesis): SpeechSynthesisVoice[] {
  return synth.getVoices()
    .filter((voice) => voice.localService)
    .sort((a, b) => {
      const aEnglish = a.lang.toLowerCase().startsWith("en") ? 0 : 1;
      const bEnglish = b.lang.toLowerCase().startsWith("en") ? 0 : 1;
      return aEnglish - bEnglish || a.lang.localeCompare(b.lang) || a.name.localeCompare(b.name);
    });
}

export function chooseVoice(
  voices: SpeechSynthesisVoice[],
  settings: VoiceSettings,
  dialect: Dialect,
): SpeechSynthesisVoice | null {
  if (settings.voiceURI) {
    const saved = voices.find((voice) => voice.voiceURI === settings.voiceURI && voice.localService);
    if (saved) return saved;
  }
  const defaultVoice = voices.find((voice) => voice.default && voice.localService);
  if (defaultVoice) return defaultVoice;
  const language = dialect === "american" ? "en-us" : "en-gb";
  return voices.find((voice) => voice.lang.toLowerCase() === language)
    ?? voices.find((voice) => voice.lang.toLowerCase().startsWith("en"))
    ?? voices[0]
    ?? null;
}

export function voiceLabel(voice: SpeechSynthesisVoice): string {
  let language = voice.lang || "Unknown language";
  if (voice.lang) {
    try {
      language = new Intl.DisplayNames(["en"], { type: "language" }).of(voice.lang) ?? voice.lang;
    } catch {
      language = voice.lang;
    }
  }
  return `${voice.name} · ${language}`;
}

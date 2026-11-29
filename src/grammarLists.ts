// Each novel's grammar-check dictionary and ignored problems. They're kept on
// the server so every device checks a novel the same way. This device keeps a
// copy in localStorage for offline checks; words added or problems ignored
// while offline wait there and are sent on the next sync.

import {
  isDictionaryWord,
  isIgnoredHash,
  MAX_GRAMMAR_BATCH,
  type GrammarLists,
} from "../shared/grammarLists";
import { api, ApiError } from "./api";

interface Stored {
  /** What the server last said the novel has. */
  words: string[];
  ignored: string[];
  /** Added on this device and not yet accepted by the server. */
  pendingWords: string[];
  pendingIgnored: string[];
}

const PREFIX = "lantern-grammar-lists:";
// Before lists belonged to novels, each device kept one dictionary and one
// list of ignored problems for every novel.
const LEGACY_DICTIONARY_KEY = "lantern-dictionary";
const LEGACY_IGNORED_KEY = "lantern-grammar-ignored";
/** When this device first copied its old lists into novels. */
const LEGACY_SINCE_KEY = "lantern-grammar-legacy-since";
/** Novels this device has already copied its old lists into. */
const LEGACY_COPIED_KEY = "lantern-grammar-legacy-copied";

const memory = new Map<string, Stored>();
const listeners = new Set<(projectId: string) => void>();
const flushing = new Map<string, Promise<void>>();

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage full or blocked: the lists still apply until the page closes.
  }
}

function strings(value: unknown, valid: (v: unknown) => v is string): string[] {
  return Array.isArray(value) ? value.filter(valid) : [];
}

function stored(projectId: string): Stored {
  let s = memory.get(projectId);
  if (s) return s;
  let raw: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(read(PREFIX + projectId) ?? "{}");
    if (parsed && typeof parsed === "object") raw = parsed as Record<string, unknown>;
  } catch {
    // A damaged copy: start empty, and the next sync fills it in.
  }
  s = {
    words: strings(raw.words, isDictionaryWord),
    ignored: strings(raw.ignored, isIgnoredHash),
    pendingWords: strings(raw.pendingWords, isDictionaryWord),
    pendingIgnored: strings(raw.pendingIgnored, isIgnoredHash),
  };
  memory.set(projectId, s);
  return s;
}

function save(projectId: string, next: Stored) {
  const before = fingerprint(lists(memory.get(projectId) ?? next));
  memory.set(projectId, next);
  write(PREFIX + projectId, JSON.stringify(next));
  if (fingerprint(lists(next)) !== before) for (const fn of listeners) fn(projectId);
}

const fingerprint = (l: GrammarLists) => JSON.stringify([[...l.words].sort(), [...l.ignored].sort()]);

const union = (a: string[], b: string[]) => [...new Set([...a, ...b])];

function lists(s: Stored): GrammarLists {
  return { words: union(s.words, s.pendingWords), ignored: union(s.ignored, s.pendingIgnored) };
}

/** The novel's dictionary words and ignored problems as this device knows them. */
export function grammarLists(projectId: string): GrammarLists {
  return lists(stored(projectId));
}

/** Calls `fn` with the novel's id whenever its lists gain entries. Returns a function that stops it. */
export function onGrammarListsChange(fn: (projectId: string) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Adds a word to the novel's dictionary, on every device. */
export function addDictionaryWord(projectId: string, word: string): Promise<void> {
  if (!isDictionaryWord(word)) return Promise.resolve();
  const s = stored(projectId);
  if (!s.words.includes(word) && !s.pendingWords.includes(word)) {
    save(projectId, { ...s, pendingWords: [...s.pendingWords, word] });
  }
  return flush(projectId);
}

/** Ignores a problem (by Harper's context hash) in the novel, on every device. */
export function addIgnoredProblem(projectId: string, hash: string): Promise<void> {
  if (!isIgnoredHash(hash)) return Promise.resolve();
  const s = stored(projectId);
  if (!s.ignored.includes(hash) && !s.pendingIgnored.includes(hash)) {
    save(projectId, { ...s, pendingIgnored: [...s.pendingIgnored, hash] });
  }
  return flush(projectId);
}

/** Whether the server turned the entries down for good, so sending them again won't help. */
function refused(e: unknown): boolean {
  return e instanceof ApiError && (e.status === 400 || e.status === 404);
}

/** Sends this device's pending entries, one request at a time per novel. */
function flush(projectId: string): Promise<void> {
  const previous = flushing.get(projectId) ?? Promise.resolve();
  const next = previous.then(async () => {
    for (;;) {
      const s = stored(projectId);
      const words = s.pendingWords.slice(0, MAX_GRAMMAR_BATCH);
      const ignored = s.pendingIgnored.slice(0, MAX_GRAMMAR_BATCH);
      if (!words.length && !ignored.length) return;
      let server: GrammarLists;
      try {
        server = await api.addGrammarEntries(projectId, { words, ignored });
      } catch (e) {
        if (!refused(e)) return; // offline or a passing failure: try again on the next sync
        console.warn("Lantern couldn't save grammar dictionary changes", e);
        server = { words: s.words, ignored: s.ignored };
      }
      // Entries added while the request was out stay pending.
      const now = stored(projectId);
      save(projectId, {
        words: server.words,
        ignored: server.ignored,
        pendingWords: now.pendingWords.filter((w) => !words.includes(w)),
        pendingIgnored: now.pendingIgnored.filter((h) => !ignored.includes(h)),
      });
    }
  });
  const settled = next.catch(() => {});
  flushing.set(projectId, settled);
  return settled;
}

function readJson(key: string): unknown {
  try {
    return JSON.parse(read(key) ?? "null");
  } catch {
    return null;
  }
}

/**
 * Copies this device's old, device-wide lists into a novel the first time it's
 * synced here, so words added before lists belonged to novels still apply to the
 * novels they were added for. Novels created after the copying began don't get them.
 */
function copyLegacyLists(projectId: string, createdAt: string) {
  const words = strings(readJson(LEGACY_DICTIONARY_KEY), isDictionaryWord);
  // Harper's export is JSON whose 64-bit numbers don't survive JSON.parse, so read the digits.
  const ignored = (read(LEGACY_IGNORED_KEY)?.match(/\d+/g) ?? []).filter(isIgnoredHash);
  if (!words.length && !ignored.length) return;

  let since = read(LEGACY_SINCE_KEY);
  if (!since) {
    since = new Date().toISOString();
    write(LEGACY_SINCE_KEY, since);
  }
  const copied = strings(readJson(LEGACY_COPIED_KEY), (v): v is string => typeof v === "string");
  if (copied.includes(projectId) || createdAt >= since) return;

  const s = stored(projectId);
  save(projectId, {
    ...s,
    pendingWords: union(s.pendingWords, words.filter((w) => !s.words.includes(w))),
    pendingIgnored: union(s.pendingIgnored, ignored.filter((h) => !s.ignored.includes(h))),
  });
  write(LEGACY_COPIED_KEY, JSON.stringify([...copied, projectId]));
}

/**
 * Brings this device's copy of the novel's lists up to date: sends anything
 * added here, then fetches what other devices have added. Quietly does nothing
 * more when offline.
 */
export async function syncGrammarLists(projectId: string, createdAt: string): Promise<void> {
  copyLegacyLists(projectId, createdAt);
  await flush(projectId);
  let server: GrammarLists;
  try {
    server = await api.grammarLists(projectId);
  } catch {
    return; // the copy on this device still applies
  }
  const s = stored(projectId);
  save(projectId, { ...s, words: server.words, ignored: server.ignored });
}

/** Forgets every novel's lists kept in memory (for tests). */
export function resetGrammarListsForTests() {
  memory.clear();
  listeners.clear();
  flushing.clear();
}

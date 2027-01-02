// The writer's own words for the My words lens, the same in every novel and on every device. The copy
// here is for reading offline: changing the list needs a connection. Locking Lantern removes it (lock.ts).

import { lensWord } from "../shared/lensWords";
import { api, ApiError } from "./api";
import { isLocked, LENS_WORDS_KEY } from "./lock";

/** How many changes have started or finished, so a list read before one isn't taken for the latest. */
let changes = 0;

/** The list as this device last knew it, or null if it hasn't been read here. */
export function savedLensWords(): string[] | null {
  try {
    const words: unknown = JSON.parse(localStorage.getItem(LENS_WORDS_KEY) ?? "null");
    return Array.isArray(words) ? words.filter((word): word is string => typeof word === "string" && lensWord(word) === word) : null;
  } catch {
    return null; // blocked storage or a damaged copy
  }
}

function save(words: string[]): string[] {
  try {
    // An answer that lands after Lantern was locked isn't kept.
    if (!isLocked()) localStorage.setItem(LENS_WORDS_KEY, JSON.stringify(words));
  } catch {
    // Storage full or blocked: the list still applies until the page closes.
  }
  return words;
}

/** The list as the server has it, or null if it can't be fetched or has changed meanwhile. */
export async function fetchLensWords(): Promise<string[] | null> {
  const before = changes;
  try {
    const { words } = await api.lensWords();
    return before === changes ? save(words) : null;
  } catch {
    return null; // the copy on this device still applies
  }
}

/** Add to the list, or remove from it. Throws an Error whose message is for the writer. */
export async function changeLensWords(word: string, add: boolean, offline: boolean): Promise<string[]> {
  const needsConnection = `${add ? "Adding to" : "Removing from"} My words needs a connection. Go online and try again.`;
  if (offline) throw new Error(needsConnection);
  changes++;
  try {
    return save((await (add ? api.addLensWord : api.removeLensWord)(word)).words);
  } catch (e) {
    throw e instanceof ApiError ? e : new Error(needsConnection);
  } finally {
    changes++;
  }
}

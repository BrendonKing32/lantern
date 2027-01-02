// Which of two spellings the writer keeps in a novel. They're kept on the server, so every device
// has them. The copy here is only for reading offline: choosing needs a connection.

import { canKeep, isSpellingPair, type SpellingChoice } from "../shared/spellings";
import { api, ApiError } from "./api";

const PREFIX = "lantern-spellings:";
/** How many changes have started or finished, so a list read before one isn't taken for the latest. */
let changes = 0;

/** The choices as this device last knew them. */
export function savedSpellingChoices(projectId: string): SpellingChoice[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(PREFIX + projectId) ?? "[]");
    return Array.isArray(raw) ? raw.filter((c) => isSpellingPair(c?.pair) && canKeep(c.pair, c.keep)) : [];
  } catch {
    return []; // Blocked storage or a damaged copy: nothing is decided until they're fetched.
  }
}

function save(projectId: string, choices: SpellingChoice[]): SpellingChoice[] {
  try {
    localStorage.setItem(PREFIX + projectId, JSON.stringify(choices));
  } catch {
    // Storage full or blocked: they still apply until the page closes.
  }
  return choices;
}

/** The choices as the server has them, or null if they can't be fetched or have changed meanwhile. */
export async function fetchSpellingChoices(projectId: string): Promise<SpellingChoice[] | null> {
  const before = changes;
  try {
    const choices = await api.spellings(projectId);
    return before === changes ? save(projectId, choices) : null;
  } catch {
    return null; // the copy on this device still applies
  }
}

/**
 * Keep one of a pair, or both with null. Undefined leaves it to be decided again. Throws an Error
 * whose message is for the writer.
 */
export async function chooseSpelling(projectId: string, pair: string, keep: string | null | undefined, offline: boolean): Promise<SpellingChoice[]> {
  const needsConnection = "Choosing a spelling needs a connection. Go online and try again.";
  if (offline) throw new Error(needsConnection);
  changes++;
  try {
    return save(projectId, await (keep === undefined ? api.decideSpellingAgain(projectId, pair) : api.keepSpelling(projectId, pair, keep)));
  } catch (e) {
    throw e instanceof ApiError ? e : new Error(needsConnection);
  } finally {
    changes++;
  }
}

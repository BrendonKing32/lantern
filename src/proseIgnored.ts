// The words this novel's prose lenses leave alone, and the phrases Habits does. They're kept on the server, so every device marks
// a novel the same way. The copy here is only for reading offline: changing a list needs a connection.

import { canIgnore, IGNORING_LENSES, type IgnoringLens, type ProseIgnored } from "../shared/proseIgnored";
import { api, ApiError } from "./api";

const PREFIX = "lantern-prose-ignored:";
/** How many changes have started or finished, so a list read before one isn't taken for the latest. */
let changes = 0;

/** The lists as this device last knew them. */
export function savedProseIgnored(projectId: string): ProseIgnored {
  const lists: ProseIgnored = { filter: [], echoes: [], adverbs: [], dialogue: [], phrases: [] };
  try {
    const raw = JSON.parse(localStorage.getItem(PREFIX + projectId) ?? "{}") as Record<string, unknown> | null;
    for (const lens of IGNORING_LENSES) {
      const words = raw?.[lens];
      if (Array.isArray(words)) lists[lens] = words.filter((word) => canIgnore(lens, word));
    }
  } catch {
    // Blocked storage or a damaged copy: nothing is ignored until the lists are fetched.
  }
  return lists;
}

function save(projectId: string, lists: ProseIgnored): ProseIgnored {
  try {
    localStorage.setItem(PREFIX + projectId, JSON.stringify(lists));
  } catch {
    // Storage full or blocked: the lists still apply until the page closes.
  }
  return lists;
}

/** The lists as the server has them, or null if they can't be fetched or have changed meanwhile. */
export async function fetchProseIgnored(projectId: string): Promise<ProseIgnored | null> {
  const before = changes;
  try {
    const lists = await api.proseIgnored(projectId);
    return before === changes ? save(projectId, lists) : null;
  } catch {
    return null; // the copy on this device still applies
  }
}

/** Ignore a word or phrase, or mark it again. Throws an Error whose message is for the writer. */
export async function changeProseIgnored(
  projectId: string, lens: IgnoringLens, word: string, ignore: boolean, offline: boolean,
): Promise<ProseIgnored> {
  const what = lens === "phrases" ? "phrase" : "word";
  const needsConnection = `${ignore ? `Ignoring a ${what}` : `Marking a ${what} again`} needs a connection. Go online and try again.`;
  if (offline) throw new Error(needsConnection);
  changes++;
  try {
    return save(projectId, await (ignore ? api.ignoreProse : api.markProseAgain)(projectId, lens, word));
  } catch (e) {
    throw e instanceof ApiError ? e : new Error(needsConnection);
  } finally {
    changes++;
  }
}

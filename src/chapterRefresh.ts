// The open editor's check for changes saved elsewhere (docs/design/performance.md, Step 5):
// ask for the chapter's version, and download its text only when that is newer.
import type { ChapterWithContent } from "../shared/types";
import { api, ApiError } from "./api";

export interface RefreshHost {
  /** Still open, nothing unsaved, no save in flight, not waiting on a conflict. */
  quiet: () => boolean;
  /** The version the editor holds. */
  version: () => number;
  /** Put the newer server text in the editor. */
  apply: (server: ChapterWithContent) => void;
  /** Show **Signed out**, as a save does. */
  signedOut: () => void;
}

export type RefreshOutcome = "unchanged" | "busy" | "applied" | "signedout" | "failed";

export async function refreshChapter(
  id: string,
  host: RefreshHost,
  client: Pick<typeof api, "chapterVersion" | "getChapter"> = api,
): Promise<RefreshOutcome> {
  try {
    const latest = await client.chapterVersion(id);
    if (latest.version <= host.version()) return "unchanged";
    // Unsaved writing meets the newer version on its next save instead.
    if (!host.quiet()) return "busy";
    const server = await client.getChapter(id);
    if (!host.quiet()) return "busy";
    if (server.version <= host.version()) return "unchanged";
    host.apply(server);
    return "applied";
  } catch (e) {
    // Nothing on screen changes and the next check tries again, except a lapsed sign-in.
    if (e instanceof ApiError && e.status === 401) {
      host.signedOut();
      return "signedout";
    }
    return "failed";
  }
}

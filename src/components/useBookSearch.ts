import { useState } from "react";
import type { ChapterMeta, PlanSearch } from "../../shared/types";
import { mapConcurrent } from "../../shared/concurrency";
import { api, describeError } from "../api";
import { rememberedGroups, rememberGroups, type SearchGroup } from "../planSearch";
import { findBookMatches, type SearchMatch } from "../search";
import { chapterText, isNetworkError } from "../sync";
import type { SearchChapter } from "./useSearchChapter";

export const CHAPTER_READ_CONCURRENCY = 6;
export const MAX_SHOWN = 500;
export const PLAN_NEEDS_CONNECTION = "Cards, notes and the Story Guide need a connection to search.";

/** One half of a search: the chapters, or everything else. Null until it's asked for. */
export type SearchPart<T> = { state: "loading" } | { state: "done"; found: T } | { state: "failed"; message: string } | null;
export interface ChapterResults { matches: SearchMatch[]; more: boolean }

interface Inputs {
  projectId: string;
  chapters: ChapterMeta[];
  /** The open chapter's text, which may not be saved yet. */
  currentChapter: SearchChapter | null;
  offline: boolean;
  /** Changes when chapters were split or joined, which leaves the results out of date. */
  refresh: number;
}

const hasPlanning = (groups: readonly SearchGroup[]) => groups.some((g) => g !== "chapters");

/**
 * What was searched for and found. The novel view keeps it, so the writer can open a result, come
 * back to **Search** and open the next. Closing the novel clears it.
 */
export function useBookSearch({ projectId, chapters, currentChapter, offline, refresh }: Inputs) {
  const [query, setQuery] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [groups, setGroupsState] = useState<SearchGroup[]>(rememberedGroups);
  /** The search the results are for. */
  const [searched, setSearched] = useState<{ term: string; caseSensitive: boolean } | null>(null);
  const [inChapters, setInChapters] = useState<SearchPart<ChapterResults>>(null);
  const [inPlan, setInPlan] = useState<SearchPart<PlanSearch>>(null);
  /** Said in place of the number of results. */
  const [message, setMessage] = useState("");
  /** Groups whose results are folded away. */
  const [closed, setClosed] = useState<SearchGroup[]>([]);
  /** The result opened last, to come back to. */
  const [opened, setOpened] = useState<string | null>(null);
  // Goes up when a search starts or its results stop being true, so a late answer is dropped.
  const [run] = useState(() => ({ chapters: 0, plan: 0 }));

  const clear = (why: string) => {
    run.chapters++;
    run.plan++;
    setSearched(null);
    setInChapters(null);
    setInPlan(null);
    setClosed([]);
    setOpened(null);
    setMessage(why);
  };
  const [searchedAt, setSearchedAt] = useState(refresh);
  if (searchedAt !== refresh) {
    setSearchedAt(refresh);
    clear(searched || message ? "The chapters have changed. Search again." : "");
  }

  const searchChapters = async (term: string, matchCase: boolean) => {
    const mine = ++run.chapters;
    setInChapters({ state: "loading" });
    let result: SearchPart<ChapterResults>;
    try {
      const loaded = await mapConcurrent(chapters, CHAPTER_READ_CONCURRENCY, async (chapter) =>
        [chapter.id, chapter.id === currentChapter?.id ? currentChapter.content : await chapterText(chapter.id)] as const);
      const missing = loaded.find(([, content]) => content === null);
      if (missing) throw new Error(`Couldn't load “${chapters.find((c) => c.id === missing[0])?.title ?? "a chapter"}” for searching.`);
      const found = findBookMatches(chapters, new Map(loaded.map(([id, content]) => [id, content ?? ""])), term, matchCase, MAX_SHOWN + 1);
      result = { state: "done", found: { matches: found.slice(0, MAX_SHOWN), more: found.length > MAX_SHOWN } };
    } catch (error) {
      result = { state: "failed", message: error instanceof Error ? error.message : "The chapters couldn't be searched." };
    }
    if (mine === run.chapters) setInChapters(result);
  };

  const searchPlan = async (term: string, matchCase: boolean) => {
    const mine = ++run.plan;
    if (offline) return setInPlan({ state: "failed", message: PLAN_NEEDS_CONNECTION });
    setInPlan({ state: "loading" });
    const result: SearchPart<PlanSearch> = await api.searchPlan(projectId, { query: term, matchCase }).then(
      (found) => ({ state: "done", found }),
      (error) => ({ state: "failed", message: isNetworkError(error) ? PLAN_NEEDS_CONNECTION : describeError(error) }),
    );
    if (mine === run.plan) setInPlan(result);
  };

  /** Search the groups turned on. Both halves load at once, and each shows as it arrives. */
  const search = async (text = query) => {
    const term = text.trim();
    clear(!term ? "Enter a word or phrase to search." : !groups.length ? "Choose at least one place to search." : "");
    if (!term || !groups.length) return;
    setSearched({ term, caseSensitive });
    await Promise.all([
      groups.includes("chapters") && searchChapters(term, caseSensitive),
      hasPlanning(groups) && searchPlan(term, caseSensitive),
    ]);
  };

  /** Choose the groups. One that the search on screen hasn't covered yet is searched now. */
  const setGroups = (next: SearchGroup[]) => {
    setGroupsState(next);
    rememberGroups(next);
    if (!searched) return;
    if (next.includes("chapters") && !inChapters) void searchChapters(searched.term, searched.caseSensitive);
    if (hasPlanning(next) && !inPlan) void searchPlan(searched.term, searched.caseSensitive);
  };

  /** The chapters' text was replaced, so what was found in it is gone. The rest is as it was. */
  const textReplaced = () => {
    run.chapters++;
    setInChapters(null);
    setMessage("Search again to see the changed text.");
  };

  return {
    query, setQuery, caseSensitive, setCaseSensitive, groups, setGroups, searched, inChapters, inPlan, message,
    closed, setClosed, opened, setOpened, search, textReplaced,
  };
}

export type BookSearch = ReturnType<typeof useBookSearch>;

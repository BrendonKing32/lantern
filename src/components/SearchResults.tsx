import type { ReactNode } from "react";
import type { ChapterMeta, PlanMatch } from "../../shared/types";
import { ALL_GROUPS, markMatches, nothingIn, planGroups, SEARCH_GROUPS, whereFound, type SearchGroup } from "../planSearch";
import type { SearchMatch } from "../search";
import { MAX_SHOWN, type BookSearch } from "./useBookSearch";

const START = "Search includes unsaved drafts saved on this device.";

/** What the search found, in a line: "3 matches in chapters and 5 other results." */
export function searchStatus({ message, searched, inChapters, inPlan, groups }: Pick<BookSearch, "message" | "searched" | "inChapters" | "inPlan" | "groups">): string {
  if (message) return message;
  if (!searched) return START;
  if (!groups.length) return "Choose at least one place to search.";
  const chapters = groups.includes("chapters") ? inChapters : null;
  const plan = groups.some((g) => g !== "chapters") ? inPlan : null;
  if (chapters?.state === "loading" || plan?.state === "loading") return "Searching…";
  const inText = chapters?.state === "done" ? chapters.found.matches.length : 0;
  const more = chapters?.state === "done" && chapters.found.more;
  const others = plan?.state === "done" ? planGroups(plan.found, groups).reduce((sum, g) => sum + g.results.length, 0) : 0;
  const plus = plan?.state === "done" && planGroups(plan.found, groups).some((g) => g.more) ? "+" : "";
  const matches = `${more ? `${MAX_SHOWN}+` : inText} ${inText === 1 ? "match" : "matches"}`;
  const shown = more ? ` (showing the first ${MAX_SHOWN})` : "";
  const results = (kind: string) => `${others.toLocaleString()}${plus} ${kind}${others === 1 ? "result" : "results"}`;
  if (inText) return others ? `${matches} in chapters${shown} and ${results("other ")}.` : `${matches}${shown}.`;
  if (others) return `${results("")}.`;
  if (chapters?.state === "failed" || plan?.state === "failed") return chapters?.state === "done" || plan?.state === "done" ? "Nothing found in what could be searched." : "";
  return "No matches found.";
}

/** Which groups to search, and a way to look in the chapters alone. */
export function SearchGroups({ groups, onGroups, disabled }: { groups: SearchGroup[]; onGroups: (groups: SearchGroup[]) => void; disabled: boolean }) {
  const chaptersOnly = groups.length === 1 && groups[0] === "chapters";
  return (
    <fieldset className="search-groups" disabled={disabled}>
      <legend>Look in</legend>
      {SEARCH_GROUPS.map(({ id, name }) => (
        <label key={id}>
          <input type="checkbox" checked={groups.includes(id)}
            onChange={(e) => onGroups(ALL_GROUPS.filter((g) => (g === id ? e.target.checked : groups.includes(g))))} />
          {name}
        </label>
      ))}
      <button type="button" className="btn btn-quiet" onClick={() => onGroups(chaptersOnly ? [...ALL_GROUPS] : ["chapters"])}>
        {chaptersOnly ? "Everything" : "Chapters only"}
      </button>
    </fieldset>
  );
}

interface Props {
  search: BookSearch;
  chapters: ChapterMeta[];
  onOpenMatch: (match: SearchMatch) => void;
  onOpenResult: (result: PlanMatch, term: string) => void;
}

/** What was found, a heading to each group: chapters first, and those with nothing named at the end. */
export function SearchResults({ search, chapters, onOpenMatch, onOpenResult }: Props) {
  const { searched, groups, inChapters, inPlan, closed, setClosed, setOpened } = search;
  if (!searched) return null;
  const nothing: string[] = [];

  const group = (id: SearchGroup, name: string, count: string, items: ReactNode) => {
    const open = !closed.includes(id);
    return (
      <section key={id} className="search-group" aria-label={name}>
        <h3>
          <button type="button" aria-expanded={open} onClick={() => setClosed(open ? [...closed, id] : closed.filter((g) => g !== id))}>
            {name} ({count})
          </button>
        </h3>
        {open && <ol className="search-results">{items}</ol>}
      </section>
    );
  };
  const result = (key: string, title: string, excerpt: string, where: string, open: () => void) => (
    <li key={key}>
      <button type="button" className="search-result" data-result={key} onClick={() => { setOpened(key); open(); }}>
        <strong>{title}</strong>
        <span>{markMatches(excerpt, searched.term, searched.caseSensitive).map(({ text, match }, i) => (match ? <mark key={i}>{text}</mark> : text))}</span>
        <small>{where}</small>
      </button>
    </li>
  );

  const inText = () => {
    if (!groups.includes("chapters") || !inChapters) return null;
    if (inChapters.state === "loading") return <p className="search-status">Searching the chapters…</p>;
    if (inChapters.state === "failed") return <p className="search-status bible-error" role="alert">{inChapters.message}</p>;
    // A chapter deleted since the search has nothing to open.
    const titles = new Map(chapters.map((c) => [c.id, c.title]));
    const matches = inChapters.found.matches.map((match, i) => ({ match, n: i + 1 })).filter(({ match }) => titles.has(match.chapterId));
    if (!matches.length) return void nothing.push("Chapters");
    return group("chapters", "Chapters", `${matches.length}${inChapters.found.more ? "+" : ""}`, matches.map(({ match, n }) =>
      result(`${match.chapterId}:${match.index}`, titles.get(match.chapterId)!, match.excerpt, `Match ${n}`, () => onOpenMatch(match))));
  };
  const elsewhere = () => {
    if (!groups.some((g) => g !== "chapters") || !inPlan) return null;
    if (inPlan.state === "loading") return <p className="search-status">Searching everything else…</p>;
    if (inPlan.state === "failed") return <p className="search-status bible-error" role="alert">{inPlan.message}</p>;
    return planGroups(inPlan.found, groups).map(({ id, name, results, more }) => {
      if (!results.length) return void nothing.push(name);
      return group(id, name, `${results.length}${more ? "+" : ""}`, results.map((r) =>
        result(`${r.kind}:${r.id}`, r.title, r.excerpt, whereFound(r), () => onOpenResult(r, searched.term))));
    });
  };

  return (
    <div className="search-found">
      {inText()}
      {elsewhere()}
      {nothing.length > 0 && <p className="search-status">{nothingIn(nothing)}</p>}
    </div>
  );
}

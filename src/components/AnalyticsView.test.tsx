import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AnalyticsChapterActivity, AnalyticsRecords, AnalyticsSessions, ProjectAnalytics } from "../../shared/types";
import { api } from "../api";
import { AnalyticsView } from "./AnalyticsView";
import { activityLine, netWords } from "./ChapterActivity";
import { duration } from "./WritingSessions";

const hooks = vi.hoisted(() => ({ slots: [] as any[], index: 0, effects: [] as (() => void)[], dirty: false }));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useState(initial: unknown) {
      const i = hooks.index++;
      if (!(i in hooks.slots)) hooks.slots[i] = typeof initial === "function" ? (initial as () => unknown)() : initial;
      return [hooks.slots[i], (value: any) => {
        hooks.slots[i] = typeof value === "function" ? value(hooks.slots[i]) : value;
        hooks.dirty = true;
      }];
    },
    useMemo(factory: () => unknown) {
      hooks.index++;
      return factory();
    },
    useEffect(effect: () => void | (() => void), deps: unknown[]) {
      const i = hooks.index++;
      const previous = hooks.slots[i];
      if (previous && deps.every((dep, n) => Object.is(dep, previous.deps[n]))) return;
      hooks.effects.push(() => {
        previous?.cleanup?.();
        hooks.slots[i] = { deps, cleanup: effect() };
      });
    },
  };
});
vi.mock("../api", () => ({
  api: { projectAnalytics: vi.fn() },
  describeError: (err: unknown) => String(err),
}));

/** Calls function components so the whole tree is plain elements. */
function expand(node: any): any {
  if (Array.isArray(node)) return node.map(expand);
  if (!node || typeof node !== "object" || !("props" in node)) return node;
  if (typeof node.type === "function") return expand(node.type(node.props));
  return { type: node.type, props: { ...node.props, children: expand(node.props.children) } };
}
function elements(node: any): any[] {
  if (!node || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap(elements);
  return [node, ...elements(node.props?.children)];
}
function text(node: any): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node !== "object") return String(node);
  if (Array.isArray(node)) return node.map(text).join("");
  return text(node.props?.children);
}

const activity = (id: string | null, words: number, revised = 0): AnalyticsChapterActivity => ({
  chapter_id: id, title: id === null ? "" : `Chapter ${id}`, words, revised, saves: 3, last_at: "2026-03-12T10:00:00.000Z",
});
const noSessions: AnalyticsSessions = {
  count: 0, median_minutes: null, words_per_hour: null, mostly_revision: false,
  lengths: { under_15: 0, to_45: 0, to_90: 0, over_90: 0 }, longest: null,
};
const noRecords: AnalyticsRecords = { best_day: null, best_week: null, longest_run: null };
const analytics = (rows: AnalyticsChapterActivity[], sessions = noSessions, records = noRecords): ProjectAnalytics => ({
  range: 30, since: "2026-02-12", bucket: "day", patterns_since: null,
  project_words: 0, target_words: null, target_date: null,
  period_words: 0, period_revised: 0, active_days: 0, average_per_active_day: 0,
  projected_date: null, deadline_pace: null,
  days: [], chapters: [],
  weekday: Array.from({ length: 7 }, (_, period) => ({ period, words: 0, revised: 0, saves: 0 })),
  hours: Array.from({ length: 24 }, (_, period) => ({ period, words: 0, revised: 0, saves: 0 })),
  chapter_activity: rows,
  sessions,
  records,
});

describe("Analytics → Writing", () => {
  let tree: any;
  let onOpenChapter: ReturnType<typeof vi.fn<(chapterId: string) => void>>;
  const render = () => {
    hooks.index = 0;
    hooks.dirty = false;
    tree = expand(AnalyticsView({
      projectId: "p", chapters: [], entries: [], onOpenChapter, onOpenPassage: () => {}, onOpenQuote: () => {}, onOpenEcho: () => {}, dialect: "american" as const, habits: { current: null }, onOpenNotes: () => {}, onOpenEntry: () => {},
      milestones: [], milestonesError: null, onCompareMilestone: () => {}, targetWords: null, offline: false,
    }));
    for (const effect of hooks.effects.splice(0)) effect();
  };
  const settle = async () => {
    for (let i = 0; i < 10; i++) {
      render();
      await Promise.resolve();
      await Promise.resolve();
      if (!hooks.dirty) break;
    }
  };
  const panel = () => elements(tree).find((element) => element.type === "section" && element.props["aria-labelledby"] === "analytics-went");
  const rows = () => elements(panel()).filter((element) => element.type === "li");
  const buttons = () => elements(panel()).filter((element) => element.type === "button");
  const load = async (rows: AnalyticsChapterActivity[], sessions?: AnalyticsSessions, records?: AnalyticsRecords) => {
    vi.mocked(api.projectAnalytics).mockResolvedValue(analytics(rows, sessions, records));
    await settle();
  };

  beforeEach(() => {
    hooks.slots = []; hooks.effects = []; hooks.dirty = false;
    onOpenChapter = vi.fn();
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.mocked(api.projectAnalytics).mockReset();
  });

  it("shows the first 10 chapters, then the rest after Show all", async () => {
    await load(Array.from({ length: 12 }, (_, i) => activity(String(i + 1), 1000 - i * 10)));
    expect(vi.mocked(api.projectAnalytics)).toHaveBeenCalledWith("p", 30);
    expect(rows()).toHaveLength(10);
    const more = buttons().find((button) => text(button) === "Show all 12 chapters");
    expect(more).toBeDefined();
    more.props.onClick();
    await settle();
    expect(rows()).toHaveLength(12);
    expect(text(rows().at(-1))).toContain("Chapter 12");
    expect(buttons().some((button) => text(button).startsWith("Show all"))).toBe(false);
  });

  it("puts deleted chapters last, without a button", async () => {
    await load([activity("1", 50, 10), activity(null, 900, 0)]);
    const last = rows().at(-1);
    expect(text(last)).toContain("Deleted chapters");
    expect(elements(last).some((element) => element.type === "button")).toBe(false);
    expect(text(last)).toContain("+900 net · 0 revised");
    expect(buttons().map(text)).toEqual(["Chapter 1"]);
  });

  it("opens a chapter from its title", async () => {
    await load([activity("1", 50), activity("2", 20)]);
    buttons().find((button) => text(button) === "Chapter 2").props.onClick();
    expect(onOpenChapter).toHaveBeenCalledWith("2");
  });

  it("draws only the revised bar when net words are negative", async () => {
    await load([activity("cut", -600, 40)]);
    const bars = elements(rows()[0]).filter((element) => element.type === "i");
    expect(bars.map((bar) => bar.props.className)).toEqual(["revision"]);
    expect(text(rows()[0])).toContain("\u2212600 net · 40 revised · last ");
  });

  it("says when nothing was autosaved", async () => {
    await load([]);
    expect(rows()).toHaveLength(0);
    expect(text(panel())).toContain("No autosaved writing in this range.");
    expect(text(panel())).toContain("Counts autosaved writing. Restores, replacements and accepted AI drafts aren't included.");
  });

  const sessionsPanel = () => elements(tree).find((element) => element.type === "section" && element.props["aria-labelledby"] === "analytics-sessions");

  it("says when there are no sessions in the range", async () => {
    await load([]);
    expect(text(sessionsPanel())).toContain("No sessions in this range.");
  });

  it("summarises sessions, their lengths and the longest", async () => {
    await load([], {
      count: 14, median_minutes: 40, words_per_hour: 2100, mostly_revision: false,
      lengths: { under_15: 3, to_45: 6, to_90: 4, over_90: 1 },
      longest: { started_at: new Date(new Date().getFullYear(), 2, 9, 12).toISOString(), minutes: 130, words: 1880 },
    });
    const panel = text(sessionsPanel());
    expect(panel).toContain("14 sessions · usually 40 min · 2,100 words/hour");
    expect(panel).toContain(`Longest: 2 h 10 min on ${new Date(new Date().getFullYear(), 2, 9).toLocaleDateString(undefined, { month: "short", day: "numeric" })}, 1,880 net words`);
    expect(elements(sessionsPanel()).filter((element) => element.type === "i")).toHaveLength(4);
    expect(panel).not.toContain("Mostly revision");
  });

  it("shows mostly revision instead of words per hour", async () => {
    await load([], { ...noSessions, count: 2, median_minutes: 90, mostly_revision: true, lengths: { under_15: 0, to_45: 0, to_90: 0, over_90: 2 } });
    const panel = text(sessionsPanel());
    expect(panel).toContain("2 sessions · usually 1 h 30 min");
    expect(panel).not.toContain("words/hour");
    expect(panel).toContain("Mostly revision in this range");
  });

  const recordsRow = () => elements(tree).find((element) => element.type === "section" && element.props["aria-label"] === "Records");

  it("shows records, and hides a card with no data", async () => {
    const year = new Date().getFullYear();
    const day = (d: number) => new Date(year, 2, d).toLocaleDateString(undefined, { month: "short", day: "numeric" });
    await load([], undefined, {
      best_day: { day: `${year}-03-09`, words: 1880 },
      best_week: null,
      longest_run: { start: `${year}-03-04`, end: `${year}-03-10`, days: 7 },
    });
    const row = text(recordsRow());
    expect(row).toContain(`Best day${(1880).toLocaleString()}net words on ${day(9)}`);
    expect(row).not.toContain("Best week");
    expect(row).toContain(`Longest run7days in a row writing this novel, ${day(4)} – ${day(10)}`);
  });

  it("leaves out the records row when there are none", async () => {
    await load([]);
    expect(recordsRow()).toBeUndefined();
  });
});

describe("activity line", () => {
  it("formats net words with a sign and thousands", () => {
    expect(netWords(1240)).toBe(`+${(1240).toLocaleString()} net`);
    expect(netWords(-600)).toBe("\u2212600 net");
    expect(netWords(0)).toBe("0 net");
    const line = activityLine({ ...activity("1", 1240, 380), last_at: new Date(new Date().getFullYear(), 2, 12, 12).toISOString() });
    expect(line).toBe(`+${(1240).toLocaleString()} net · 380 revised · last ${new Date(new Date().getFullYear(), 2, 12).toLocaleDateString(undefined, { month: "short", day: "numeric" })}`);
  });
});

describe("session lengths", () => {
  it("uses min under an hour and h min above", () => {
    expect(duration(5)).toBe("5 min");
    expect(duration(40)).toBe("40 min");
    expect(duration(59.6)).toBe("1 h");
    expect(duration(60)).toBe("1 h");
    expect(duration(130)).toBe("2 h 10 min");
  });
});

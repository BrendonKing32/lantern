import { afterEach, describe, expect, it, vi } from "vitest";
import type { BibleEntry, NovelSeriesGuide, SeriesEntry } from "../../shared/types";

vi.mock("../sync", () => ({ loadBible: vi.fn(), loadNovelSeriesGuide: vi.fn() }));
vi.mock("../local", () => ({ cache: { setBible: vi.fn() } }));

const { sameSeriesGuide, storyGuideLinks, watchSeriesGuide } = await import("./useStoryGuideEntries");

const seriesEntry = (id: string, name: string, updated_at = "2026-01-01T00:00:00Z"): SeriesEntry => ({
  id, series_id: "s1", kind: "character", name, aliases: [], body: "", born: "", created_at: "2026-01-01T00:00:00Z", updated_at,
});
const guide = (seriesId: string | null, entries: SeriesEntry[], title = "Saga"): NovelSeriesGuide => ({
  series: seriesId ? { id: seriesId, title } : null,
  entries,
});
const ash = seriesEntry("e1", "Ash");

/** A window and document to fire events at, and a guide loader the test answers by hand. */
function setup(online = true) {
  const win = new EventTarget();
  const doc = Object.assign(new EventTarget(), { visibilityState: "visible" as DocumentVisibilityState });
  const replies: ((g: NovelSeriesGuide) => void)[] = [];
  const load = vi.fn((_id: string) => new Promise<{ data: NovelSeriesGuide }>((done) => replies.push((data) => done({ data }))));
  const state = { online };
  const env = { load, win, doc, online: () => state.online } as unknown as Parameters<typeof watchSeriesGuide>[2];
  const reply = async (g: NovelSeriesGuide) => {
    replies.shift()!(g);
    await new Promise((r) => setTimeout(r, 0));
  };
  return { win, doc, load, state, env, reply };
}

const stops: (() => void)[] = [];
afterEach(() => { stops.splice(0).forEach((stop) => stop()); });

describe("watchSeriesGuide", () => {
  it("fetches when the novel opens, then again on focus, on the tab shown again and on online", async () => {
    const t = setup();
    const onGuide = vi.fn();
    stops.push(watchSeriesGuide("p1", onGuide, t.env));
    expect(t.load).toHaveBeenCalledTimes(1);
    await t.reply(guide("s1", [ash]));
    expect(onGuide).toHaveBeenLastCalledWith(guide("s1", [ash]));

    t.win.dispatchEvent(new Event("focus"));
    expect(t.load).toHaveBeenCalledTimes(2);
    await t.reply(guide(null, []));
    expect(onGuide).toHaveBeenLastCalledWith(guide(null, []));

    t.doc.visibilityState = "hidden";
    t.doc.dispatchEvent(new Event("visibilitychange"));
    expect(t.load).toHaveBeenCalledTimes(2);
    t.doc.visibilityState = "visible";
    t.doc.dispatchEvent(new Event("visibilitychange"));
    expect(t.load).toHaveBeenCalledTimes(3);
    await t.reply(guide(null, []));

    t.win.dispatchEvent(new Event("online"));
    expect(t.load).toHaveBeenCalledTimes(4);
    expect(t.load).toHaveBeenLastCalledWith("p1");
  });

  it("fetches nothing on return while offline", async () => {
    const t = setup();
    stops.push(watchSeriesGuide("p1", vi.fn(), t.env));
    await t.reply(guide("s1", [ash]));
    t.state.online = false;
    t.win.dispatchEvent(new Event("focus"));
    t.doc.dispatchEvent(new Event("visibilitychange"));
    expect(t.load).toHaveBeenCalledTimes(1);
  });

  it("fetches nothing while an earlier fetch is still running", async () => {
    const t = setup();
    stops.push(watchSeriesGuide("p1", vi.fn(), t.env));
    // Coming back usually fires both focus and visibilitychange: one fetch is enough.
    t.win.dispatchEvent(new Event("focus"));
    t.doc.dispatchEvent(new Event("visibilitychange"));
    expect(t.load).toHaveBeenCalledTimes(1);
    await t.reply(guide("s1", [ash]));
    t.win.dispatchEvent(new Event("focus"));
    t.doc.dispatchEvent(new Event("visibilitychange"));
    expect(t.load).toHaveBeenCalledTimes(2);
  });

  it("ignores a reply that arrives after the novel changed, and stops listening", async () => {
    const t = setup();
    const onGuide = vi.fn();
    const stop = watchSeriesGuide("p1", onGuide, t.env);
    stop();
    await t.reply(guide("s1", [ash]));
    expect(onGuide).not.toHaveBeenCalled();
    t.win.dispatchEvent(new Event("focus"));
    expect(t.load).toHaveBeenCalledTimes(1);
  });

  it("keeps watching after a failed fetch", async () => {
    const t = setup();
    t.load.mockRejectedValueOnce(new Error("Server error"));
    stops.push(watchSeriesGuide("p1", vi.fn(), t.env));
    await new Promise((r) => setTimeout(r, 0));
    t.win.dispatchEvent(new Event("focus"));
    expect(t.load).toHaveBeenCalledTimes(2);
  });
});

describe("sameSeriesGuide", () => {
  it("treats an unchanged reply as the same guide, so the old object is kept", () => {
    expect(sameSeriesGuide(guide("s1", [ash, seriesEntry("e2", "Ember")]), guide("s1", [seriesEntry("e2", "Ember"), seriesEntry("e1", "Ash")]))).toBe(true);
    expect(sameSeriesGuide(guide(null, []), guide(null, []))).toBe(true);
  });

  it("sees another series, a renamed series, and added, removed or edited entries", () => {
    const old = guide("s1", [ash]);
    expect(sameSeriesGuide(old, guide("s2", [ash]))).toBe(false);
    expect(sameSeriesGuide(old, guide("s1", [ash], "Saga, renamed"))).toBe(false);
    expect(sameSeriesGuide(old, guide(null, []))).toBe(false);
    expect(sameSeriesGuide(old, guide("s1", []))).toBe(false);
    expect(sameSeriesGuide(old, guide("s1", [ash, seriesEntry("e2", "Ember")]))).toBe(false);
    expect(sameSeriesGuide(old, guide("s1", [seriesEntry("e3", "Ash")]))).toBe(false);
    expect(sameSeriesGuide(old, guide("s1", [seriesEntry("e1", "Ash", "2026-02-01T00:00:00Z")]))).toBe(false);
  });
});

describe("storyGuideLinks", () => {
  it("follows a changed series guide in the name lookup and the editor's list", () => {
    const own: BibleEntry[] = [];
    const before = storyGuideLinks(own, guide("s1", [ash]));
    expect(before.index.get("ash")?.id).toBe("e1");
    expect(before.linkEntries.map((e) => e.name)).toEqual(["Ash"]);

    const after = storyGuideLinks(own, guide("s2", [seriesEntry("e9", "Wren")]));
    expect(after.index.get("ash")).toBeUndefined();
    expect(after.index.get("wren")?.id).toBe("e9");
    expect(after.linkEntries.map((e) => e.name)).toEqual(["Wren"]);
  });
});

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ChapterMeta } from "../shared/types";
import { chaptersChanged, type HabitsBook } from "./bookHabitsKept";
import { trackChapterActivity } from "./chapterActivity";

const device = vi.hoisted(() => ({ drafts: {} as Record<string, string>, copies: {} as Record<string, { content: string; version: number }> }));
vi.mock("./local", () => ({
  drafts: { read: async (id: string) => (id in device.drafts ? { content: device.drafts[id] } : null) },
  chapters: { read: async (id: string) => device.copies[id] ?? null },
}));

const book: HabitsBook = { chapters: [{ id: "a", title: "One", version: 3 }, { id: "b", title: "Two", version: 1 }], texts: ["First.", "Second."] };
const now = (...list: [string, number][]) => list.map(([id, version]) => ({ id, version, title: "Renamed" }) as ChapterMeta);
const same = now(["a", 3], ["b", 1]);

beforeEach(() => {
  vi.useFakeTimers();
  device.drafts = {};
  device.copies = { a: { content: "First.", version: 3 }, b: { content: "Second.", version: 1 } };
});
afterEach(() => vi.useRealTimers());

async function changed(chapters: ChapterMeta[]) {
  const answer = chaptersChanged(book, chapters);
  await vi.advanceTimersByTimeAsync(1000);
  return answer;
}

it("isn't changed by a new title, or by saving the text that was read", async () => {
  expect(await changed(same)).toBe(false);
  device.copies.a.version = 4;
  expect(await changed(now(["a", 4], ["b", 1]))).toBe(false);
});

it("is changed by a chapter added, deleted or moved", async () => {
  expect(await changed(now(["a", 3]))).toBe(true);
  expect(await changed(now(["a", 3], ["b", 1], ["c", 0]))).toBe(true);
  expect(await changed(now(["b", 1], ["a", 3]))).toBe(true);
});

it("is changed by writing, saved or not", async () => {
  device.drafts.b = "Second, again.";
  expect(await changed(same)).toBe(true);
  device.drafts.b = "Second."; // put back as it was
  expect(await changed(same)).toBe(false);
  delete device.drafts.b;
  device.copies.b = { content: "Second, again.", version: 2 };
  expect(await changed(same)).toBe(true);
});

it("is changed when the server has text this device doesn't, once a save has had time to land", async () => {
  expect(await changed(now(["a", 4], ["b", 1]))).toBe(true);
  setTimeout(() => { device.copies.a.version = 4; }, 200);
  expect(await changed(now(["a", 4], ["b", 1]))).toBe(false);
});

it("waits for writing still on its way to this device", async () => {
  void trackChapterActivity("a", new Promise<void>((resolve) => setTimeout(() => { device.drafts.a = "New."; resolve(); }, 300)));
  expect(await changed(same)).toBe(true);
});

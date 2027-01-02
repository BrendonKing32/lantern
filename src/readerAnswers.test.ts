import { describe, expect, it } from "vitest";
import { ReaderAnswers } from "./readerAnswers";
import { readerKeyFor } from "./readerProgress";

const KEY = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

/** Local storage that can be full (nothing new is kept) or blocked (nothing works). */
function fakeStorage() {
  const items = new Map<string, string>();
  const state = { full: false, blocked: false };
  const check = () => { if (state.blocked) throw new Error("SecurityError"); };
  return {
    items, state,
    getItem: (name: string) => { check(); return items.get(name) ?? null; },
    setItem: (name: string, value: string) => { check(); if (state.full) throw new Error("QuotaExceededError"); items.set(name, value); },
    removeItem: (name: string) => { check(); items.delete(name); },
  };
}

describe("a reader's answers in their browser", () => {
  it("keeps drafts by link and question, through a reload", () => {
    const storage = fakeStorage();
    const page = new ReaderAnswers("t1", storage);
    page.type("q1", "Half a thou");
    page.type("q2", "Another");
    const reloaded = new ReaderAnswers("t1", storage);
    expect([reloaded.text("q1"), reloaded.text("q2"), reloaded.text("q3")]).toEqual(["Half a thou", "Another", ""]);
    expect(new ReaderAnswers("t2", storage).text("q1")).toBe("");
    page.type("q1", "");
    page.type("q2", "");
    expect(storage.items.size).toBe(0);
  });

  it("shows a sent answer again, and knows when it has been changed", () => {
    const storage = fakeStorage();
    const page = new ReaderAnswers("t", storage);
    page.type("q", " Yes ");
    expect(page.isSent("q", "Why?")).toBe(false);
    page.sent("q", "Why?", " Yes ");
    const reloaded = new ReaderAnswers("t", storage);
    expect([reloaded.text("q"), reloaded.isSent("q", "Why?")]).toEqual(["Yes", true]);
    reloaded.type("q", "");
    expect([reloaded.text("q"), reloaded.isSent("q", "Why?")]).toEqual(["", false]);
    reloaded.type("q", "Yes");
    expect(reloaded.isSent("q", "Why?")).toBe(true);
    // Words that changed since make it an answer still to send.
    expect([reloaded.isSent("q", "Why not?"), reloaded.text("q")]).toEqual([false, "Yes"]);
  });

  it("keeps what was typed while an answer was on its way", () => {
    const page = new ReaderAnswers("t", fakeStorage());
    page.type("q", "Yes and no");
    page.sent("q", "Why?", "Yes");
    expect([page.text("q"), page.isSent("q", "Why?")]).toEqual(["Yes and no", false]);
  });

  it("makes one key for answers, only once asked, that isn't the reading-progress key", () => {
    const storage = fakeStorage();
    const progress = readerKeyFor("t", storage, () => OTHER);
    const page = new ReaderAnswers("t", storage, () => KEY);
    page.type("q", "Yes");
    expect([...storage.items.values()].join()).not.toContain(KEY);
    expect(page.key()).toBe(KEY);
    expect(page.key()).not.toBe(progress);
    expect(readerKeyFor("t", storage, () => "new")).toBe(OTHER);
    expect(new ReaderAnswers("t", storage, () => "new").key()).toBe(KEY);
    storage.items.set("lantern:answers:t:key", "not a key");
    expect(new ReaderAnswers("t", storage, () => OTHER).key()).toBe(OTHER);
  });

  it("holds everything for the page when storage is blocked, missing or full", () => {
    const [blocked, full] = [fakeStorage(), fakeStorage()];
    blocked.state.blocked = true;
    full.state.full = true;
    for (const storage of [blocked, full, null]) {
      const keys = [KEY, OTHER];
      const page = new ReaderAnswers("t", storage, () => keys.shift()!);
      page.type("q", "Yes");
      page.keepName("Sam");
      expect([page.key(), page.key(), page.text("q"), page.name(), page.isKept("q")]).toEqual([KEY, KEY, "Yes", "Sam", false]);
      page.sent("q", "Why?", "Yes");
      expect(page.isSent("q", "Why?")).toBe(true);
    }
  });

  it("shows the newest text when storage fills up, and stores it once there is room", () => {
    const storage = fakeStorage();
    const page = new ReaderAnswers("t", storage);
    page.type("q", "Old");
    storage.state.full = true;
    page.type("q", "New");
    expect([page.text("q"), page.isKept("q")]).toEqual(["New", false]);
    storage.state.full = false;
    page.type("q", "Newer");
    expect(page.isKept("q")).toBe(true);
    expect(new ReaderAnswers("t", storage).text("q")).toBe("Newer");
  });

  it("ignores stored text it can't read, and sees what another copy of the page kept", () => {
    const storage = fakeStorage();
    const page = new ReaderAnswers("t", storage);
    for (const text of ["{", "7", "null", "[]", '{"draft":3,"sent":"x"}', '{"sent":{"body":"Yes"}}']) {
      storage.items.set("lantern:answers:t:question:q", text);
      expect([page.text("q"), page.isSent("q", "Why?")]).toEqual(["", false]);
    }
    new ReaderAnswers("t", storage).type("q", "From the newer copy");
    expect(page.text("q")).toBe("From the newer copy");
    expect([page.owns("lantern:answers:t:question:q"), page.owns(null), page.owns("lantern:reader:t")]).toEqual([true, true, false]);
  });
});

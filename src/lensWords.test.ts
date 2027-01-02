import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError } from "./api";
import { changeLensWords, fetchLensWords, savedLensWords } from "./lensWords";
import { applyStatus, LENS_WORDS_KEY, lockedByServer, lockHere, unlockedHere } from "./lock";

const open = { enabled: true, unlocked: true, idle_minutes: 15, pin: false, retry_after: null };

beforeEach(() => {
  const items = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => void items.set(k, v), removeItem: (k: string) => void items.delete(k),
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("My words on this device", () => {
  it("keeps what the server said for reading offline, and tells an empty list from one not read yet", async () => {
    vi.spyOn(api, "lensWords").mockResolvedValueOnce({ words: [] }).mockResolvedValueOnce({ words: ["a little"] }).mockRejectedValueOnce(new TypeError("offline"));
    expect(savedLensWords()).toBeNull();
    await fetchLensWords();
    expect(savedLensWords()).toEqual([]);
    await fetchLensWords();
    expect(await fetchLensWords()).toBeNull();
    expect(savedLensWords()).toEqual(["a little"]);
  });

  it("isn't taken in by a damaged copy", () => {
    for (const bad of ["{", "null", '{"words":["just"]}', '"just"']) {
      localStorage.setItem(LENS_WORDS_KEY, bad);
      expect(savedLensWords()).toBeNull();
    }
    localStorage.setItem(LENS_WORDS_KEY, '["just",7,"Not  tidy"]');
    expect(savedLensWords()).toEqual(["just"]);
  });

  it("says a change needs a connection, and passes on what the server says", async () => {
    const add = vi.spyOn(api, "addLensWord").mockRejectedValueOnce(new TypeError("offline")).mockRejectedValueOnce(new ApiError(400, "Full", null));
    await expect(changeLensWords("just", true, true)).rejects.toThrow("Adding to My words needs a connection. Go online and try again.");
    await expect(changeLensWords("just", false, true)).rejects.toThrow("Removing from My words needs a connection.");
    expect(add).not.toHaveBeenCalled();
    await expect(changeLensWords("just", true, false)).rejects.toThrow("needs a connection");
    await expect(changeLensWords("just", true, false)).rejects.toThrow("Full");
  });

  it("drops a list read before a change that finished first", async () => {
    let answer!: (list: { words: string[] }) => void;
    vi.spyOn(api, "lensWords").mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    vi.spyOn(api, "addLensWord").mockResolvedValue({ words: ["just"] });
    const reading = fetchLensWords();
    await changeLensWords("just", true, false);
    answer({ words: [] });
    expect(await reading).toBeNull();
    expect(savedLensWords()).toEqual(["just"]);
  });

  it("is cleared however this device comes to be locked", () => {
    for (const lock of [lockHere, lockedByServer, () => applyStatus({ ...open, unlocked: false })]) {
      unlockedHere(open);
      localStorage.setItem(LENS_WORDS_KEY, '["just"]');
      applyStatus(open);
      expect(savedLensWords()).toEqual(["just"]);
      lock();
      expect(savedLensWords()).toBeNull();
    }
  });

  it("isn't kept again by an answer that lands after locking", async () => {
    applyStatus(open);
    let answer!: (list: { words: string[] }) => void;
    vi.spyOn(api, "lensWords").mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    const reading = fetchLensWords();
    lockHere();
    answer({ words: ["just"] });
    await reading;
    expect(savedLensWords()).toBeNull();
  });
});

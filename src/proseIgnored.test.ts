import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError } from "./api";
import { changeProseIgnored, fetchProseIgnored, savedProseIgnored } from "./proseIgnored";

const NONE = { filter: [], echoes: [], adverbs: [], dialogue: [], phrases: [] };
const LAMP = { ...NONE, echoes: ["lamp"] };

beforeEach(() => {
  const items = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => void items.set(k, v) });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("ignored words on this device", () => {
  it("keeps what the server said for reading offline", async () => {
    vi.spyOn(api, "proseIgnored").mockResolvedValueOnce(LAMP).mockRejectedValueOnce(new TypeError("offline"));
    expect(await fetchProseIgnored("p")).toEqual(LAMP);
    expect(await fetchProseIgnored("p")).toBeNull();
    expect(savedProseIgnored("p")).toEqual(LAMP);
    expect(savedProseIgnored("q")).toEqual(NONE);
  });

  it("starts empty from a damaged copy", () => {
    for (const bad of ["{", "null", '{"echoes":"lamp"}', '{"echoes":[7]}']) {
      localStorage.setItem("lantern-prose-ignored:p", bad);
      expect(savedProseIgnored("p")).toEqual(NONE);
    }
  });

  it("reads a copy from before Dialogue could ignore words", () => {
    localStorage.setItem("lantern-prose-ignored:p", '{"filter":[],"echoes":["lamp"],"adverbs":[]}');
    expect(savedProseIgnored("p")).toEqual(LAMP);
  });

  it("accepts an older Worker's answer without Dialogue, and keeps lists it doesn't know", async () => {
    const answer = (body: unknown) => vi.stubGlobal("fetch", vi.fn(async () => Response.json(body)));
    answer({ filter: [], echoes: ["lamp"], adverbs: [] });
    expect(await fetchProseIgnored("p")).toEqual(LAMP);
    // As a page from before this change gets one it doesn't know.
    answer({ ...LAMP, later: ["word"] });
    expect(await fetchProseIgnored("p")).toMatchObject(LAMP);
    expect(savedProseIgnored("p")).toEqual(LAMP);
  });

  it("keeps phrases, which an older Worker or an older copy doesn't have", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ filter: [], echoes: ["lamp"], adverbs: [], dialogue: [] })));
    expect(await fetchProseIgnored("p")).toEqual(LAMP);
    localStorage.setItem("lantern-prose-ignored:p", '{"filter":["two words"],"echoes":["lamp"],"adverbs":[],"dialogue":[]}');
    expect(savedProseIgnored("p")).toEqual(LAMP);
    const phrases = { ...LAMP, phrases: ["shook their head", "o'clock on 3 may"] };
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(phrases)));
    expect(await fetchProseIgnored("p")).toEqual(phrases);
    expect(savedProseIgnored("p")).toEqual(phrases);
    await expect(changeProseIgnored("p", "phrases", "let out a breath", true, true)).rejects.toThrow("Ignoring a phrase needs a connection.");
    await expect(changeProseIgnored("p", "phrases", "let out a breath", false, true)).rejects.toThrow("Marking a phrase again needs a connection.");
  });

  it("says a change needs a connection, and keeps nothing for later", async () => {
    const send = vi.spyOn(api, "ignoreProse").mockRejectedValue(new TypeError("offline"));
    await expect(changeProseIgnored("p", "echoes", "lamp", true, true)).rejects.toThrow("Ignoring a word needs a connection.");
    expect(send).not.toHaveBeenCalled();
    await expect(changeProseIgnored("p", "echoes", "lamp", true, false)).rejects.toThrow("Ignoring a word needs a connection.");
    await expect(changeProseIgnored("p", "echoes", "lamp", false, true)).rejects.toThrow("Marking a word again needs a connection.");
    expect(savedProseIgnored("p")).toEqual(NONE);
  });

  it("passes on what the server says when it refuses", async () => {
    vi.spyOn(api, "ignoreProse").mockRejectedValue(new ApiError(400, "Too many", null));
    await expect(changeProseIgnored("p", "echoes", "lamp", true, false)).rejects.toThrow("Too many");
  });

  it("drops a list read before a change that finished first", async () => {
    let answer!: (lists: typeof LAMP) => void;
    vi.spyOn(api, "proseIgnored").mockReturnValue(new Promise((resolve) => { answer = resolve; }) as never);
    vi.spyOn(api, "ignoreProse").mockResolvedValue(LAMP);
    const reading = fetchProseIgnored("p");
    await changeProseIgnored("p", "echoes", "lamp", true, false);
    answer(NONE as never);
    expect(await reading).toBeNull();
    expect(savedProseIgnored("p")).toEqual(LAMP);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError } from "./api";
import { changeProseIgnored, fetchProseIgnored, savedProseIgnored } from "./proseIgnored";

const NONE = { filter: [], echoes: [], adverbs: [] };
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

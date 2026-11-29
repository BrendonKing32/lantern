import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GrammarLists } from "../shared/grammarLists";
import { api, ApiError } from "./api";
import {
  addDictionaryWord,
  addIgnoredProblem,
  grammarLists,
  onGrammarListsChange,
  resetGrammarListsForTests,
  syncGrammarLists,
} from "./grammarLists";

let saved: Map<string, string>;
let server: Record<string, GrammarLists>;
let online: boolean;

const serverLists = (id: string) => (server[id] ??= { words: [], ignored: [] });

beforeEach(() => {
  resetGrammarListsForTests();
  saved = new Map();
  server = {};
  online = true;
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => saved.set(key, value),
  });
  vi.spyOn(api, "grammarLists").mockImplementation(async (id) => {
    if (!online) throw new TypeError("Failed to fetch");
    return structuredClone(serverLists(id));
  });
  vi.spyOn(api, "addGrammarEntries").mockImplementation(async (id, entries) => {
    if (!online) throw new TypeError("Failed to fetch");
    const s = serverLists(id);
    s.words = [...new Set([...s.words, ...(entries.words ?? [])])];
    s.ignored = [...new Set([...s.ignored, ...(entries.ignored ?? [])])];
    return structuredClone(s);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("grammar lists", () => {
  it("sends words and ignored problems to the novel and tells listeners", async () => {
    const changed = vi.fn();
    onGrammarListsChange(changed);
    await addDictionaryWord("p", "Eärendil");
    await addIgnoredProblem("p", "1991856004376031228");
    expect(server.p).toEqual({ words: ["Eärendil"], ignored: ["1991856004376031228"] });
    expect(grammarLists("p")).toEqual(server.p);
    expect(grammarLists("q")).toEqual({ words: [], ignored: [] });
    expect(changed).toHaveBeenCalledWith("p");
  });

  it("keeps additions made offline and sends them on the next sync", async () => {
    online = false;
    await addDictionaryWord("p", "dinnae");
    expect(grammarLists("p").words).toEqual(["dinnae"]); // applies here straight away
    expect(server.p).toBeUndefined();

    // A reload keeps the pending word.
    resetGrammarListsForTests();
    expect(grammarLists("p").words).toEqual(["dinnae"]);

    online = true;
    serverLists("p").words.push("Gondor"); // added on another device
    await syncGrammarLists("p", "2020-01-01T00:00:00.000Z");
    expect(server.p.words).toEqual(["Gondor", "dinnae"]);
    expect(grammarLists("p").words).toEqual(["Gondor", "dinnae"]);
  });

  it("drops entries the server refuses instead of sending them forever", async () => {
    vi.mocked(api.addGrammarEntries).mockRejectedValueOnce(new ApiError(400, "full", null));
    await addDictionaryWord("p", "dinnae");
    expect(grammarLists("p").words).toEqual([]);
  });

  it("copies the device's old lists only into novels that existed before", async () => {
    saved.set("lantern-dictionary", JSON.stringify(["Eärendil", "not a word"]));
    // Harper's export, whose hash is too big for a JavaScript number.
    saved.set("lantern-grammar-ignored", '{"context_hashes":[1991856004376031228]}');

    await syncGrammarLists("old", "2020-01-01T00:00:00.000Z");
    expect(server.old).toEqual({ words: ["Eärendil"], ignored: ["1991856004376031228"] });

    await syncGrammarLists("new", new Date(Date.now() + 60_000).toISOString());
    expect(server.new).toEqual({ words: [], ignored: [] });

    // Only once per novel: a word removed on the server later doesn't come back from this device.
    server.old.words = [];
    await syncGrammarLists("old", "2020-01-01T00:00:00.000Z");
    expect(server.old.words).toEqual([]);
  });
});

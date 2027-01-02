import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api, ApiError } from "./api";
import { chooseSpelling, fetchSpellingChoices, savedSpellingChoices } from "./spellingChoices";

const GREY = { pair: "gray\ngrey", keep: "grey" };
const NEEDS_CONNECTION = "Choosing a spelling needs a connection. Go online and try again.";
let items: Map<string, string>;

beforeEach(() => {
  items = new Map();
  vi.stubGlobal("localStorage", { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => void items.set(k, v) });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("keeps what the server said for reading offline, for each novel", async () => {
  vi.spyOn(api, "spellings").mockResolvedValueOnce([GREY]).mockRejectedValueOnce(new TypeError("offline"));
  expect(await fetchSpellingChoices("p")).toEqual([GREY]);
  expect(await fetchSpellingChoices("p")).toBeNull();
  expect(savedSpellingChoices("p")).toEqual([GREY]);
  expect(savedSpellingChoices("q")).toEqual([]);
});

it("passes over a damaged copy", () => {
  for (const damaged of ["{", "null", "{}", '[null, 7, {"pair":"grey"}, {"pair":"gray\\ngrey","keep":"blue"}]']) {
    items.set("lantern-spellings:p", damaged);
    expect(savedSpellingChoices("p")).toEqual([]);
  }
});

it("keeps one, keeps both, and leaves a pair to decide again", async () => {
  const keep = vi.spyOn(api, "keepSpelling").mockResolvedValue([GREY]);
  const again = vi.spyOn(api, "decideSpellingAgain").mockResolvedValue([]);
  expect(await chooseSpelling("p", GREY.pair, "grey", false)).toEqual([GREY]);
  expect(savedSpellingChoices("p")).toEqual([GREY]);
  await chooseSpelling("p", GREY.pair, null, false);
  expect(keep.mock.calls).toEqual([["p", GREY.pair, "grey"], ["p", GREY.pair, null]]);
  expect(await chooseSpelling("p", GREY.pair, undefined, false)).toEqual([]);
  expect(again).toHaveBeenCalledWith("p", GREY.pair);
  expect(savedSpellingChoices("p")).toEqual([]);
});

it("says when it needs a connection, or what the server said", async () => {
  const keep = vi.spyOn(api, "keepSpelling").mockRejectedValueOnce(new TypeError("Failed to fetch")).mockRejectedValueOnce(new ApiError(400, "Too many", null));
  await expect(chooseSpelling("p", GREY.pair, "grey", true)).rejects.toThrow(NEEDS_CONNECTION);
  expect(keep).not.toHaveBeenCalled();
  await expect(chooseSpelling("p", GREY.pair, "grey", false)).rejects.toThrow(NEEDS_CONNECTION);
  await expect(chooseSpelling("p", GREY.pair, "grey", false)).rejects.toThrow("Too many");
  expect(savedSpellingChoices("p")).toEqual([]);
});

it("doesn't take a list read before a choice for the latest", async () => {
  let answer: (choices: []) => void = () => {};
  vi.spyOn(api, "spellings").mockReturnValue(new Promise((resolve) => { answer = resolve; }) as never);
  vi.spyOn(api, "keepSpelling").mockResolvedValue([GREY]);
  const reading = fetchSpellingChoices("p");
  await chooseSpelling("p", GREY.pair, "grey", false);
  answer([]);
  expect(await reading).toBeNull();
  expect(savedSpellingChoices("p")).toEqual([GREY]);
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChapterMeta, RevisionRound } from "../shared/types";

const mocks = vi.hoisted(() => ({
  rounds: vi.fn(), startRound: vi.fn(), updateRound: vi.fn(), deleteRound: vi.fn(), updateMilestone: vi.fn(), getProject: vi.fn(), create: vi.fn(), save: vi.fn(),
}));
vi.mock("./api", async (original) => ({ ...await original<typeof import("./api")>(), api: mocks }));
vi.mock("./milestones", () => ({ createMilestone: mocks.create, saveMilestoneChapters: mocks.save }));
import { ApiError } from "./api";
import { cutProgress, deleteRound, doneInRound, finishRound, roundLengths, startRound, type PendingRound } from "./revisionRounds";

const round = (fields: Partial<RevisionRound> = {}) => ({ id: "r", project_id: "p", finished_at: null, done_chapter_ids: [], ...fields }) as unknown as RevisionRound;
const aim = (name: string, note: string, cutPercent: number | null = null) => ({ name, note, cutPercent });
const refusal = (status: number, code: string) => new ApiError(status, "Refused.", { code });
let pending: { current: PendingRound | null };

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("navigator", { onLine: true });
  pending = { current: null };
  mocks.rounds.mockResolvedValue([round({ id: "old", finished_at: "2026" })]);
  mocks.create.mockResolvedValue({ id: "m" });
  mocks.startRound.mockImplementation(async (_project, input) => round({ id: input.id }));
});

describe("starting a round", () => {
  it("saves a milestone named after the aim, then starts from it", async () => {
    const { round: made, already } = await startRound("p", aim("Pace", "Note"), pending);
    expect(already).toBe(false);
    expect(mocks.create).toHaveBeenCalledWith("p", "Pace", "", null);
    expect(mocks.startRound).toHaveBeenCalledWith("p", { id: made.id, name: "Pace", note: "Note", cutPercent: null, milestoneId: "m" });
  });

  it("tries again with the same round and milestone, renamed if the aim changed", async () => {
    mocks.startRound.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await expect(startRound("p", aim("Pace", ""), pending)).rejects.toThrow("The milestone is saved, but the round didn't start.");
    const { id } = pending.current!;
    await startRound("p", aim("Dialogue", ""), pending);
    expect(mocks.create).toHaveBeenCalledOnce();
    expect(mocks.updateMilestone).toHaveBeenCalledWith("m", { name: "Dialogue" });
    expect(mocks.startRound).toHaveBeenLastCalledWith("p", { id, name: "Dialogue", note: "", cutPercent: null, milestoneId: "m" });
  });

  it("sends how much of the book to cut", async () => {
    await startRound("p", aim("Pace", "", 5), pending);
    expect(mocks.startRound).toHaveBeenCalledWith("p", expect.objectContaining({ cutPercent: 5 }));
  });

  it("finds the round an unanswered try made", async () => {
    pending.current = { id: "r", milestoneId: "m", name: "Pace" };
    mocks.rounds.mockResolvedValue([round()]);
    expect(await startRound("p", aim("Pace", ""), pending)).toMatchObject({ round: { id: "r" }, already: false });
    expect(mocks.startRound).not.toHaveBeenCalled();
  });

  it("saves no milestone when another round is open", async () => {
    mocks.rounds.mockResolvedValue([round({ id: "theirs" })]);
    expect(await startRound("p", aim("Pace", ""), pending)).toMatchObject({ round: { id: "theirs" }, already: true });
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("makes another milestone once the first has been deleted", async () => {
    mocks.startRound.mockRejectedValueOnce(refusal(400, "milestone_gone"));
    await expect(startRound("p", aim("Pace", ""), pending)).rejects.toThrow("Refused.");
    expect(pending.current).toBeNull();
    pending.current = { id: "r", milestoneId: "gone", name: "Old aim" };
    mocks.updateMilestone.mockRejectedValueOnce(refusal(404, ""));
    await startRound("p", aim("Pace", ""), pending);
    expect(mocks.create).toHaveBeenCalledTimes(2);
  });

  it("keeps nothing for the next try when the milestone isn't saved", async () => {
    mocks.create.mockRejectedValue(new Error("Save Two first: Try again."));
    await expect(startRound("p", aim("Pace", ""), pending)).rejects.toThrow("Save Two first: Try again.");
    expect(pending.current).toBeNull();
  });
});

it("finishes only once this device's writing is saved", async () => {
  const chapters = [{ id: "a" }];
  mocks.getProject.mockResolvedValue({ chapters });
  mocks.save.mockRejectedValueOnce(new Error("Save Two first."));
  await expect(finishRound(round())).rejects.toThrow("Save Two first.");
  expect(mocks.updateRound).not.toHaveBeenCalled();
  await finishRound(round());
  expect(mocks.save).toHaveBeenLastCalledWith(chapters, null);
  expect(mocks.updateRound).toHaveBeenCalledWith("r", { finished: true });
});

it("counts only ticked chapters still in the book", () => {
  const chapters = [{ id: "a" }, { id: "b" }] as ChapterMeta[];
  expect([...doneInRound(round({ done_chapter_ids: ["gone", "b"] }), chapters)]).toEqual(["b"]);
});

describe("a length to reach", () => {
  const cutting = round({ cut_percent: 5, start_words: 112_400 });
  const n = (value: number) => value.toLocaleString();

  it.each([
    ["some way off", 109_050, `${n(2_270)} to go to ${n(106_780)}.`],
    ["longer than it began", 113_000, `${n(6_220)} to go to ${n(106_780)}.`],
    ["met", 106_780, "That's the length to reach."],
    ["passed", 106_000, `780 under ${n(106_780)}, the length to reach.`],
  ])("says how far it has got when %s", (_what, now, said) => {
    expect(cutProgress(cutting, now)).toBe(`${n(112_400)} words when you began, ${n(now)} now. ${said}`);
  });

  it("is left out when the aim isn't length", () => {
    expect(cutProgress(round({ cut_percent: null, start_words: 10 }), 9)).toBeNull();
    expect(roundLengths(round({ cut_percent: null, start_words: 1, end_words: 3 }))).toBe("1 word before, 3 after.");
  });

  it("is said again once the round is finished", () => {
    expect(roundLengths({ ...cutting, end_words: 106_500 }))
      .toBe(`${n(112_400)} words before, ${n(106_500)} after. The aim was to cut 5%, to ${n(106_780)}.`);
  });
});

it("counts a round already deleted as deleted, and nothing else", async () => {
  mocks.deleteRound.mockRejectedValueOnce(refusal(404, ""));
  await deleteRound("r");
  mocks.deleteRound.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await expect(deleteRound("r")).rejects.toThrow("Failed to fetch");
});

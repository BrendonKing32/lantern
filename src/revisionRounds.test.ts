import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChapterMeta, RevisionRound } from "../shared/types";

const mocks = vi.hoisted(() => ({
  rounds: vi.fn(), startRound: vi.fn(), updateRound: vi.fn(), updateMilestone: vi.fn(), getProject: vi.fn(), create: vi.fn(), save: vi.fn(),
}));
vi.mock("./api", async (original) => ({ ...await original<typeof import("./api")>(), api: mocks }));
vi.mock("./milestones", () => ({ createMilestone: mocks.create, saveMilestoneChapters: mocks.save }));
import { ApiError } from "./api";
import { doneInRound, finishRound, startRound, type PendingRound } from "./revisionRounds";

const round = (fields: Partial<RevisionRound> = {}) => ({ id: "r", project_id: "p", finished_at: null, done_chapter_ids: [], ...fields }) as unknown as RevisionRound;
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
    const { round: made, already } = await startRound("p", "Pace", "Note", pending);
    expect(already).toBe(false);
    expect(mocks.create).toHaveBeenCalledWith("p", "Pace", "", null);
    expect(mocks.startRound).toHaveBeenCalledWith("p", { id: made.id, name: "Pace", note: "Note", milestoneId: "m" });
  });

  it("tries again with the same round and milestone, renamed if the aim changed", async () => {
    mocks.startRound.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await expect(startRound("p", "Pace", "", pending)).rejects.toThrow("The milestone is saved, but the round didn't start.");
    const { id } = pending.current!;
    await startRound("p", "Dialogue", "", pending);
    expect(mocks.create).toHaveBeenCalledOnce();
    expect(mocks.updateMilestone).toHaveBeenCalledWith("m", { name: "Dialogue" });
    expect(mocks.startRound).toHaveBeenLastCalledWith("p", { id, name: "Dialogue", note: "", milestoneId: "m" });
  });

  it("finds the round an unanswered try made", async () => {
    pending.current = { id: "r", milestoneId: "m", name: "Pace" };
    mocks.rounds.mockResolvedValue([round()]);
    expect(await startRound("p", "Pace", "", pending)).toMatchObject({ round: { id: "r" }, already: false });
    expect(mocks.startRound).not.toHaveBeenCalled();
  });

  it("saves no milestone when another round is open", async () => {
    mocks.rounds.mockResolvedValue([round({ id: "theirs" })]);
    expect(await startRound("p", "Pace", "", pending)).toMatchObject({ round: { id: "theirs" }, already: true });
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("makes another milestone once the first has been deleted", async () => {
    mocks.startRound.mockRejectedValueOnce(refusal(400, "milestone_gone"));
    await expect(startRound("p", "Pace", "", pending)).rejects.toThrow("Refused.");
    expect(pending.current).toBeNull();
    pending.current = { id: "r", milestoneId: "gone", name: "Old aim" };
    mocks.updateMilestone.mockRejectedValueOnce(refusal(404, ""));
    await startRound("p", "Pace", "", pending);
    expect(mocks.create).toHaveBeenCalledTimes(2);
  });

  it("keeps nothing for the next try when the milestone isn't saved", async () => {
    mocks.create.mockRejectedValue(new Error("Save Two first: Try again."));
    await expect(startRound("p", "Pace", "", pending)).rejects.toThrow("Save Two first: Try again.");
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

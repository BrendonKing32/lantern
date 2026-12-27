import { describe, expect, it } from "vitest";
import type { ClaudeChange } from "../shared/types";
import { changesByDay } from "./claudeChanges";

let id = 0;
const change = (target: string, at: Date, over: Partial<ClaudeChange> = {}): ClaudeChange => ({
  id: String(++id), created_at: at.toISOString(), action: "update_story_entry", target_kind: "entry",
  target_id: target, chapter_id: null, summary: `Changed the story guide entry “${target}”`, detail: "Notes", ...over,
});
const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute);

describe("changesByDay", () => {
  it("puts repeats in one row, where the newest was, with other changes in between", () => {
    const list = [
      change("Elyra", at(27, 20, 37)), change("Virexus", at(27, 20, 32)),
      change("Elyra", at(27, 20, 32)), change("Elyra", at(27, 20, 23)),
    ];
    const days = changesByDay(list);
    expect(days).toHaveLength(1);
    expect(days[0].rows).toEqual([[list[0], list[2], list[3]], [list[1]]]);
  });

  it("starts a new row on another day", () => {
    const days = changesByDay([change("Elyra", at(27, 0, 5)), change("Elyra", at(26, 23, 55))]);
    expect(days.map((d) => [d.day, d.rows.length])).toEqual([["2026-12-27", 1], ["2026-12-26", 1]]);
  });

  it("keeps different changes to one entry, and entries that share a name, apart", () => {
    const [{ rows }] = changesByDay([
      change("Elyra", at(27, 20)),
      change("Elyra", at(27, 19), { action: "create_story_entry", summary: "Added “Elyra” to the story guide" }),
      change("Elyra", at(27, 18), { summary: "Changed the story guide entry “Ely”" }),
      change("Elyra", at(27, 17), { target_id: "another" }),
    ]);
    expect(rows).toHaveLength(4);
  });
});

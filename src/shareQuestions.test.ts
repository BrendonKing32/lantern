import { describe, expect, it } from "vitest";
import type { ShareAnswer, ShareQuestion } from "../shared/types";
import { byReader, inReadingOrder, withAnswer, withQuestion } from "./shareQuestions";

const answer = (key: string, name = "", at = 1, updated = at): ShareAnswer => ({
  answer_key: key, display_name: name, body: `From ${key}`, resolved_at: null, created_at: `2026-01-0${at}`, updated_at: `2026-01-0${updated}`,
});
const question = (id: string, chapter: string | null, answers: ShareAnswer[] = [], asked = true): ShareQuestion => ({
  id, chapter_id: chapter, chapter_title: chapter, asked, body: `${id}?`, created_at: "", answers,
});
const ids = (questions: ShareQuestion[]) => questions.map((q) => q.id).join(" ");
const chapters = ["one", "two"];

describe("questions in reading order", () => {
  it("goes by chapter, then the end of the book, then those not asked", () => {
    const list = [question("gone", "old", [], false), question("end", null), question("b", "two"), question("gone2", "old", [], false),
      question("new", "three"), question("a", "one"), question("b2", "two")];
    expect(ids(inReadingOrder(list, chapters))).toBe("a b b2 new end gone gone2");
  });

  it("puts a new or moved question last at its place, and leaves one that was only reworded where it is", () => {
    const list = [question("a", "one"), question("b", "one"), question("c", "two"), question("end", null)];
    expect(ids(withQuestion(list, question("new", "one"), chapters))).toBe("a b new c end");
    expect(ids(withQuestion(list, question("a", "two"), chapters))).toBe("b c a end");
    expect(ids(withQuestion(list, question("a", null), chapters))).toBe("b c end a");
    const reworded = withQuestion(list, { ...question("a", "one"), body: "New?" }, chapters);
    expect([ids(reworded), reworded[0].body]).toEqual(["a b c end", "New?"]);
  });

  it("changes or takes out one reader's answer to one question", () => {
    const list = [question("a", "one", [answer("k1"), answer("k2")]), question("b", "one", [answer("k1")])];
    const done = withAnswer(list, "a", "k1", (row) => ({ ...row, resolved_at: "now" }));
    expect(done.map((q) => q.answers.map((row) => row.resolved_at))).toEqual([["now", null], [null]]);
    expect(withAnswer(list, "a", "k1", () => null).map((q) => q.answers.length)).toEqual([1, 1]);
  });
});

describe("answers by reader", () => {
  it("puts one key's answers together in reading order, in the order readers first answered", () => {
    const groups = byReader([
      question("a", "one", [answer("late", "Kim", 5), answer("early", "Sam", 3)]),
      question("b", "two", [answer("early", "Sam", 2)]),
      question("c", null),
    ]);
    expect(groups.map((group) => [group.name, group.answers.map(({ question: q }) => q.id).join(" ")])).toEqual([["Sam", "a b"], ["Kim", "a"]]);
  });

  it("uses the name a reader last gave, and numbers readers who can't be told apart by name", () => {
    const groups = byReader([
      question("a", "one", [answer("k1", "S", 1, 2), answer("k2", "", 2), answer("k3", "", 3), answer("k4", "Sam", 4)]),
      question("b", "two", [answer("k1", "Sam", 3), answer("k2", "", 3)]),
      question("c", null, [answer("k1", "", 6)]),
    ]);
    expect(groups.map((group) => group.name)).toEqual(["Sam", "No name", "No name (2)", "Sam (2)"]);
    expect(byReader([question("a", null)])).toEqual([]);
  });
});

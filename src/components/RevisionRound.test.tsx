import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { ChapterMeta, RevisionRound as Round } from "../../shared/types";
import { doneInRound, openRound } from "../revisionRounds";
import { RevisionRound } from "./RevisionRound";
import type { RevisionRounds } from "./useRevisionRounds";

const round = (fields: Partial<Round>): Round => ({
  id: "r", project_id: "p", name: "Trim", note: "", cut_percent: 10, milestone_id: "m", start_words: 1_000, end_words: null,
  started_at: "2026-03-01T12:00:00.000Z", finished_at: null, done_chapter_ids: [], ...fields,
});
const chapter = (id: string, word_count: number) => ({ id, title: `Chapter ${id}`, word_count }) as ChapterMeta;

const html = (list: Round[], chapters: ChapterMeta[], words: Record<string, number> = {}, offline = false) => {
  const open = openRound(list);
  const rounds = { rounds: list, error: null, open, done: open && doneInRound(open, chapters), start: { milestoneId: "m", words } } as unknown as RevisionRounds;
  return renderToStaticMarkup(<RevisionRound rounds={rounds} chapters={chapters} wordsFor={(c) => c.word_count} offline={offline}
    onOpenChapter={() => {}} onCompare={async () => {}} />);
};

it("measures the book as it is, with chapters added and deleted since", () => {
  // "gone" held 300 words and was ticked. "new" was added after the round began.
  const page = html([round({ done_chapter_ids: ["gone", "a"] })], [chapter("a", 650), chapter("new", 200)], { a: 700, gone: 300 });
  expect(page).toContain("1 of 2 chapters done");
  expect(page).toContain("1,000 words when you began, 850 now. 50 under 900, the length to reach.");
  expect(page).toContain("−50 words");
  expect(page).toContain("New, 200 words");
  expect(page).toContain("What&#x27;s changed");
  expect(page).not.toContain("Earlier rounds");
});

it("says nothing about length when the aim isn't length", () => {
  expect(html([round({ cut_percent: null })], [chapter("a", 5)])).not.toContain("when you began");
});

it("says a deleted milestone is gone in place of the comparison", () => {
  const gone = "The milestone this round began from has been deleted, so there&#x27;s nothing to compare.";
  const open = html([round({ milestone_id: null })], [chapter("a", 5)]);
  expect(open).toContain(gone);
  expect(open).not.toContain("What&#x27;s changed");
  const earlier = html([round({ milestone_id: null, finished_at: "2026-03-09T12:00:00.000Z", end_words: 900 })], [chapter("a", 5)]);
  expect(earlier).toContain(gone);
  expect(earlier).not.toContain("What changed</button>");
  expect(earlier).toContain("Reopen</button>");
});

it("lists finished rounds with their chapters still in the book, and only to read offline", () => {
  const finished = round({ finished_at: "2026-03-09T12:00:00.000Z", end_words: 912, done_chapter_ids: ["gone", "a"] });
  const page = html([finished], [chapter("a", 5), chapter("b", 5)], {}, true);
  expect(page).toContain("Earlier rounds (1)");
  expect(page).toContain("1 chapter done");
  expect(page).toContain("1,000 words before, 912 after. The aim was to cut 10%, to 900.");
  expect(page.match(/<button[^>]*disabled=""/g)).toHaveLength(3);
  expect(page).not.toContain("Start a round");
});

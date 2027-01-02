import type { ShareAnswer, ShareQuestion } from "../shared/types";

/**
 * A link's questions as its readers meet them: by chapter, then the end of the book, then any whose
 * chapter the link doesn't show. Questions at one place keep the order they came in.
 */
export function inReadingOrder(questions: readonly ShareQuestion[], chapterIds: readonly string[]): ShareQuestion[] {
  const place = (question: ShareQuestion) => {
    if (!question.asked) return Infinity;
    if (question.chapter_id === null) return chapterIds.length + 1;
    const index = chapterIds.indexOf(question.chapter_id);
    return index < 0 ? chapterIds.length : index; // a chapter added since the list was read
  };
  // Infinity - Infinity is NaN, so places are compared rather than subtracted.
  return [...questions].sort((a, b) => place(a) < place(b) ? -1 : place(a) > place(b) ? 1 : 0);
}

/** The list with a question added or changed. One that moved goes after those already there, as on the server. */
export function withQuestion(questions: readonly ShareQuestion[], changed: ShareQuestion, chapterIds: readonly string[]): ShareQuestion[] {
  const old = questions.find((question) => question.id === changed.id);
  const next = old && old.chapter_id === changed.chapter_id
    ? questions.map((question) => question.id === changed.id ? changed : question)
    : [...questions.filter((question) => question.id !== changed.id), changed];
  return inReadingOrder(next, chapterIds);
}

/** The list with one answer changed, or taken out. */
export function withAnswer(
  questions: readonly ShareQuestion[], questionId: string, key: string, change: (answer: ShareAnswer) => ShareAnswer | null,
): ShareQuestion[] {
  return questions.map((question) => question.id !== questionId ? question : {
    ...question,
    answers: question.answers.flatMap((answer) => {
      const next = answer.answer_key === key ? change(answer) : answer;
      return next ? [next] : [];
    }),
  });
}

export const NO_NAME = "No name";

export interface ReaderAnswersGroup {
  key: string;
  /** The name they last gave, numbered when another reader here has the same one, or none either. */
  name: string;
  answers: { question: ShareQuestion; answer: ShareAnswer }[];
}

/** The same answers by reader, in the order each first answered, with each one's answers in reading order. */
export function byReader(questions: readonly ShareQuestion[]): ReaderAnswersGroup[] {
  const readers = new Map<string, ReaderAnswersGroup["answers"]>();
  for (const question of questions) {
    for (const answer of question.answers) {
      const own = readers.get(answer.answer_key);
      if (own) own.push({ question, answer });
      else readers.set(answer.answer_key, [{ question, answer }]);
    }
  }
  const first = (answers: ReaderAnswersGroup["answers"]) => answers.map(({ answer }) => answer.created_at).sort()[0];
  const used = new Map<string, number>();
  return [...readers]
    .map(([key, answers]) => ({ key, answers, since: first(answers) }))
    .sort((a, b) => a.since < b.since ? -1 : a.since > b.since ? 1 : 0)
    .map(({ key, answers }) => {
      const named = answers.map(({ answer }) => answer).filter((answer) => answer.display_name)
        .sort((a, b) => a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : 0);
      const name = named[0]?.display_name ?? NO_NAME;
      const n = (used.get(name) ?? 0) + 1;
      used.set(name, n);
      return { key, name: n > 1 ? `${name} (${n})` : name, answers };
    });
}

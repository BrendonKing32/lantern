import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ShareQuestion } from "../shared/types";
import { revokedShareLink, shareLink, shareQuestion, sharedChapter } from "../src/schemas";
import worker, { type Env } from "./index";
import { memoryR2, sqliteD1 } from "./testing/d1";

let db: ReturnType<typeof sqliteD1>;
let bucket: ReturnType<typeof memoryR2>;
let env: Env;
const ts = "2026-01-01T00:00:00.000Z";
const SAM = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const KIM = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const NOT_ASKED = { error: "This question is no longer asked. Reload the page to see the ones that are.", code: "not_asked" };
const REWORDED = { error: "The author has changed this question. Open the chapter again to read it before you answer.", code: "reworded" };

beforeEach(() => {
  db = sqliteD1();
  bucket = memoryR2();
  env = { DB: db, BUCKET: bucket, ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
  for (const [project, ids] of [["p", ["one", "two", "three"]], ["other", ["elsewhere"]]] as const) {
    db.raw.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)").run(project, project, ts, ts);
    ids.forEach((id, position) => {
      db.raw.prepare("INSERT INTO chapters (id, project_id, title, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run(id, project, `Chapter ${id}`, position, ts, ts);
      bucket.objects.set(`projects/${project}/chapters/${id}.md`, `Text of ${id}.`);
    });
  }
});
afterEach(() => vi.restoreAllMocks());

type Link = { id: string; token: string };
const request = (method: string, path: string, data?: unknown) => worker.fetch(new Request(`https://lantern.test${path}`, {
  method, headers: { "content-type": "application/json" }, body: data === undefined ? undefined : JSON.stringify(data),
}), env);
const reply = async (sent: Promise<Response>) => {
  const response = await sent;
  return [response.status, await response.json()] as const;
};
const rows = (sql: string, ...args: string[]) => db.raw.prepare(sql).all(...args) as Record<string, unknown>[];

async function link(project = "p", milestoneId?: string): Promise<Link> {
  const response = await request("POST", `/api/projects/${project}/shares`, { label: "Reader", milestoneId });
  expect(response.status).toBe(201);
  return await response.json() as Link;
}
/** A copy of the book as it is now. */
async function milestone() {
  const response = await request("POST", "/api/projects/p/milestones", { name: "Draft" });
  expect(response.status).toBe(201);
  return (await response.json() as { id: string }).id;
}
async function ask(share: Link, chapterId: string | null, body: string): Promise<string> {
  const response = await request("POST", `/api/shares/${share.id}/questions`, { chapterId, body });
  expect(response.status).toBe(201);
  return (await response.json() as ShareQuestion).id;
}
/** Answers as a page that has just opened the chapter would, unless told which words it showed. */
const answer = (share: Link, id: string, body: unknown = "An answer", key: unknown = SAM, displayName?: unknown, question: unknown = wordsNow(id)) =>
  request("PUT", `/api/share/${share.token}/questions/${id}/answer`, { key, question, displayName, body });
const wordsNow = (id: string) => rows("SELECT body FROM share_questions WHERE id = ?", id)[0]?.body ?? "Gone?";
const saysNow = (id: string, key = SAM) => rows("SELECT body FROM share_answers WHERE question_id = ? AND answer_key = ?", id, key)[0]?.body ?? "Gone";
const list = async (share: Link) => {
  const response = await request("GET", `/api/shares/${share.id}/questions`);
  expect(response.status).toBe(200);
  return (await response.json() as unknown[]).map((row) => shareQuestion(row, "question"));
};
const words = (questions: { body: string }[]) => questions.map((question) => question.body);
/** What a reader who opens a chapter is asked. */
const shown = async (share: Link, chapterId: string) => {
  const response = await request("GET", `/api/share/${share.token}/chapters/${chapterId}`);
  expect(response.status).toBe(200);
  return words(sharedChapter(await response.json(), "chapter").questions);
};
/** Do something just before the Worker prepares its first statement matching this. */
function before(pattern: RegExp, act: () => void) {
  const { prepare } = db;
  db.prepare = (sql) => {
    if (pattern.test(sql)) {
      db.prepare = prepare;
      act();
    }
    return prepare(sql);
  };
}
const answerDirectly = (question: string, body = "First") => db.raw.prepare(
  "INSERT INTO share_answers (question_id, answer_key, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").run(question, KIM, body, ts, ts);

describe("the questions a link asks", () => {
  it("lists them in reading order with their answers, the end of the book last", async () => {
    const share = await link();
    await ask(share, null, "Did you guess?");
    await ask(share, "two", "Who did it?");
    const first = await ask(share, "one", "  Did you like Tom?  ");
    await ask(share, "one", "And Mara?");
    await answer(share, first, " Yes ", SAM, " Sam ");
    await answer(share, first, "No", KIM);
    const questions = await list(share);
    expect(words(questions)).toEqual(["Did you like Tom?", "And Mara?", "Who did it?", "Did you guess?"]);
    expect(questions[0]).toMatchObject({
      chapter_id: "one", chapter_title: "Chapter one", asked: true,
      answers: [{ answer_key: SAM, display_name: "Sam", body: "Yes", resolved_at: null }, { answer_key: KIM, display_name: "", body: "No" }],
    });
    expect(questions[3]).toMatchObject({ chapter_id: null, chapter_title: null, asked: true, answers: [] });
  });

  it("refuses questions that are empty, too long or after a chapter the link doesn't show", async () => {
    const share = await link();
    const draft = await link("p", await milestone());
    db.raw.exec("INSERT INTO chapters (id, project_id, title, position, created_at, updated_at) VALUES ('new', 'p', 'New', 3, '', '')");
    const add = (to: Link, body: object) => request("POST", `/api/shares/${to.id}/questions`, body);
    for (const body of ["", "  ", "x".repeat(301), 5, undefined]) expect((await add(share, { chapterId: null, body })).status).toBe(400);
    expect((await add(share, { chapterId: null, body: "x".repeat(300) })).status).toBe(201);
    for (const chapterId of ["nowhere", "elsewhere", "", 3, undefined]) expect((await add(share, { chapterId, body: "Why?" })).status).toBe(400);
    expect((await add(share, { chapterId: "new", body: "Why?" })).status).toBe(201);
    expect((await add(draft, { chapterId: "new", body: "Why?" })).status).toBe(400);
    db.raw.exec("UPDATE chapters SET deleted_at = '2026' WHERE id = 'one'");
    expect((await add(share, { chapterId: "one", body: "Why?" })).status).toBe(400);
    expect((await add(draft, { chapterId: "one", body: "Why?" })).status).toBe(201);
  });

  it("holds 20 a link when several are added at once", async () => {
    const share = await link();
    const other = await link();
    const statuses = await Promise.all(Array.from({ length: 25 }, async (_, i) =>
      (await request("POST", `/api/shares/${share.id}/questions`, { chapterId: null, body: `Question ${i}` })).status));
    expect(statuses.filter((status) => status === 201)).toHaveLength(20);
    expect(statuses.filter((status) => status === 409)).toHaveLength(5);
    expect(await list(share)).toHaveLength(20);
    await ask(other, null, "Still room here?");
  });

  it("keeps someone else's link to themselves", async () => {
    const share = await link();
    const mine = await link();
    const question = await ask(share, "one", "Private?");
    await answer(share, question);
    db.raw.prepare("UPDATE project_shares SET owner_email = 'other@example.test' WHERE id = ?").run(share.id);
    const calls: [string, string, unknown?][] = [
      ["GET", `/api/shares/${share.id}/questions`],
      ["POST", `/api/shares/${share.id}/questions`, { chapterId: null, body: "Mine" }],
      ["POST", `/api/shares/${share.id}/questions/copy`, { fromShareId: mine.id }],
      ["POST", `/api/shares/${mine.id}/questions/copy`, { fromShareId: share.id }],
      ["PATCH", `/api/share-questions/${question}`, { chapterId: null }],
      ["DELETE", `/api/share-questions/${question}`],
      ["PATCH", `/api/share-questions/${question}/answers`, { key: SAM, answer: saysNow(question), resolved: true }],
      ["DELETE", `/api/share-questions/${question}/answers`, { key: SAM, answer: saysNow(question) }],
    ];
    const kept = () => [rows("SELECT * FROM share_questions"), rows("SELECT * FROM share_answers")];
    const original = kept();
    for (const call of calls) {
      const [status, text] = await reply(request(...call));
      expect([call[1], status]).toEqual([call[1], 403]);
      expect(JSON.stringify(text)).not.toContain("Private?");
    }
    expect(kept()).toEqual(original);
    for (const path of [`/api/shares/none/questions`, `/api/share-questions/none`]) {
      expect((await request(path.includes("shares") ? "GET" : "DELETE", path)).status).toBe(404);
    }
  });

  it("fixes the words once answered, but not the place", async () => {
    const share = await link();
    const question = await ask(share, "one", "Did you like Tom?");
    await ask(share, "two", "And Mara?");
    const patch = (body: object) => reply(request("PATCH", `/api/share-questions/${question}`, body));
    expect(await patch({ body: " Did you believe Tom? " })).toMatchObject([200, { body: "Did you believe Tom?", chapter_id: "one" }]);
    expect((await patch({ body: "" }))[0]).toBe(400);
    expect((await patch({ chapterId: "elsewhere" }))[0]).toBe(400);
    await answer(share, question);
    expect(await patch({ body: "Did you hate Tom?", chapterId: "two" })).toEqual([409, {
      error: "This question has been answered, so its words can't change. Move it, or remove it with its answers.", code: "answered",
    }]);
    expect((await list(share))[0]).toMatchObject({ body: "Did you believe Tom?", chapter_id: "one" });
    expect(await patch({ body: "Did you believe Tom?", chapterId: "two" })).toMatchObject([200, { chapter_id: "two", answers: [{ body: "An answer" }] }]);
    expect(await shown(share, "two")).toEqual(["And Mara?", "Did you believe Tom?"]);
    expect(await patch({ chapterId: null })).toMatchObject([200, { chapter_id: null }]);
    // With its only answer gone, the words can change again.
    expect((await request("DELETE", `/api/share-questions/${question}/answers`, { key: SAM, answer: saysNow(question) })).status).toBe(200);
    expect((await patch({ body: "New words?" }))[0]).toBe(200);
  });

  it("keeps the words when an answer arrives at the same moment as the edit", async () => {
    const share = await link();
    const question = await ask(share, "one", "Old words?");
    before(/^UPDATE share_questions/, () => answerDirectly(question));
    expect((await request("PATCH", `/api/share-questions/${question}`, { body: "New words?" })).status).toBe(409);
    expect(await list(share)).toMatchObject([{ body: "Old words?", answers: [{ body: "First" }] }]);
  });

  it("removes a question with its answers, and marks done or deletes one answer", async () => {
    const share = await link();
    const [kept, gone] = [await ask(share, "one", "Kept?"), await ask(share, "one", "Gone?")];
    for (const question of [kept, gone]) for (const key of [SAM, KIM]) await answer(share, question, "Yes", key);
    expect((await request("DELETE", `/api/share-questions/${gone}`)).status).toBe(200);
    expect(rows("SELECT DISTINCT question_id FROM share_answers")).toEqual([{ question_id: kept }]);
    const path = `/api/share-questions/${kept}/answers`;
    expect((await request("PATCH", path, { key: SAM, resolved: "yes" })).status).toBe(400);
    expect((await request("PATCH", path, { key: SAM.toUpperCase(), answer: "Yes", resolved: true })).status).toBe(200);
    expect((await list(share))[0].answers.map((row) => row.resolved_at !== null)).toEqual([true, false]);
    expect((await request("PATCH", path, { key: SAM, answer: "Yes", resolved: false })).status).toBe(200);
    expect((await list(share))[0].answers.every((row) => row.resolved_at === null)).toBe(true);
    for (const key of [undefined, "", "sam", 4]) for (const method of ["PATCH", "DELETE"]) {
      expect((await request(method, path, { key, answer: "Yes", resolved: true })).status).toBe(400);
    }
    expect((await request("DELETE", path, { key: SAM, answer: "Yes" })).status).toBe(200);
    for (const method of ["PATCH", "DELETE"]) expect((await request(method, path, { key: SAM, answer: "Yes", resolved: true })).status).toBe(404);
    // A key is never part of an address, which request logs keep.
    for (const method of ["PATCH", "DELETE"]) expect((await request(method, `${path}/${KIM}`, { resolved: true })).status).toBe(404);
    expect((await list(share))[0].answers).toMatchObject([{ answer_key: KIM }]);
  });

  it("doesn't mark done or delete an answer whose words the author hasn't seen", async () => {
    const share = await link();
    const question = await ask(share, "one", "Why?");
    await answer(share, question, "Old words");
    const path = `/api/share-questions/${question}/answers`;
    await answer(share, question, "New words");
    for (const method of ["PATCH", "DELETE"]) {
      expect(await reply(request(method, path, { key: SAM, answer: "Old words", resolved: true }))).toEqual([409, {
        error: "The reader has changed this answer since you opened it. Read the new words, then try again.", code: "changed",
      }]);
      expect((await request(method, path, { key: SAM, resolved: true })).status).toBe(400);
    }
    expect((await list(share))[0].answers).toMatchObject([{ body: "New words", resolved_at: null }]);
    expect((await request("PATCH", path, { key: SAM, answer: "New words", resolved: true })).status).toBe(200);
    expect((await request("DELETE", path, { key: SAM, answer: "New words" })).status).toBe(200);
    expect((await list(share))[0].answers).toEqual([]);
  });

  it("keeps a revoked link's questions and answers, for reading and clearing up only", async () => {
    const share = await link();
    const question = await ask(share, "one", "Why?");
    await answer(share, question);
    await request("DELETE", `/api/shares/${share.id}`);
    expect(await list(share)).toMatchObject([{ body: "Why?", answers: [{ body: "An answer" }] }]);
    expect((await request("POST", `/api/shares/${share.id}/questions`, { chapterId: null, body: "More?" })).status).toBe(409);
    expect((await request("PATCH", `/api/share-questions/${question}`, { chapterId: null })).status).toBe(409);
    expect((await request("PATCH", `/api/share-questions/${question}/answers`, { key: SAM, answer: saysNow(question), resolved: true })).status).toBe(200);
    expect((await request("DELETE", `/api/share-questions/${question}`)).status).toBe(200);
  });
});

describe("what Share lists", () => {
  const links = async (path = "") => {
    const response = await request("GET", `/api/projects/p/shares${path}`);
    expect(response.status).toBe(200);
    return await response.json() as Record<string, unknown>[];
  };

  it("counts each link's own questions", async () => {
    const [share, other] = [await link(), await link()];
    expect(share).toMatchObject({ question_count: 0 });
    await answer(share, await ask(share, "one", "Why?"));
    await ask(share, null, "Who?");
    expect((await links()).map((row) => shareLink(row, "link"))).toMatchObject([{ id: share.id, question_count: 2 }, { id: other.id, question_count: 0 }]);
    expect(await (await request("PATCH", `/api/shares/${share.id}`, { label: "New" })).json()).toMatchObject({ question_count: 2 });
  });

  it("lists revoked links with answers, newest first, and no others", async () => {
    const [first, second, unanswered, active, foreign] = [await link(), await link(), await link(), await link(), await link("other")];
    for (const share of [first, second, active]) await answer(share, await ask(share, "one", "Why?"));
    await answer(second, await ask(second, null, "Who?"), "Me", KIM);
    await ask(unanswered, "one", "Why?");
    await answer(foreign, await ask(foreign, "elsewhere", "Why?"));
    for (const share of [first, unanswered, foreign, second]) await request("DELETE", `/api/shares/${share.id}`);
    db.raw.prepare("UPDATE project_shares SET revoked_at = '2026-01-01' WHERE id = ?").run(first.id);
    const revoked = await links("/revoked");
    expect(revoked.map((row) => revokedShareLink(row, "link"))).toEqual([
      { id: second.id, label: "Reader", created_at: expect.any(String), revoked_at: expect.any(String), question_count: 2 },
      { id: first.id, label: "Reader", created_at: expect.any(String), revoked_at: "2026-01-01", question_count: 1 },
    ]);
    expect(JSON.stringify(revoked)).not.toMatch(/token|owner/);
    // Its last answer gone, there is nothing left to keep it for.
    await request("DELETE", `/api/share-questions/${(await list(first))[0].id}/answers`, { key: SAM, answer: saysNow((await list(first))[0].id) });
    expect(await links("/revoked")).toHaveLength(1);
  });

  it("leaves out someone else's revoked link, and a deleted novel's", async () => {
    const [mine, theirs] = [await link(), await link()];
    for (const share of [mine, theirs]) {
      await answer(share, await ask(share, "one", "Why?"));
      await request("DELETE", `/api/shares/${share.id}`);
    }
    db.raw.prepare("UPDATE project_shares SET owner_email = 'other@example.test' WHERE id = ?").run(theirs.id);
    expect((await links("/revoked")).map((row) => row.id)).toEqual([mine.id]);
    expect((await request("GET", `/api/shares/${theirs.id}/questions`)).status).toBe(403);
    await request("DELETE", "/api/projects/p");
    for (const project of ["p", "none"]) expect((await request("GET", `/api/projects/${project}/shares/revoked`)).status).toBe(404);
  });
});

describe("copying questions from another link", () => {
  const copy = (to: Link, from: Link) => reply(request("POST", `/api/shares/${to.id}/questions/copy`, { fromShareId: from.id }));

  it("adds them after this link's own, without answers, skipping those already there", async () => {
    const [from, to] = [await link(), await link()];
    const first = await ask(from, "one", "Did this drag?");
    await ask(from, "two", "Did this drag?");
    await ask(from, "two", "Who did it?");
    await ask(from, null, "Did you guess?");
    await answer(from, first);
    await ask(to, "two", "My own?");
    await ask(to, "one", "Did this drag?");
    const [status, copied] = await copy(to, from);
    expect(status).toBe(200);
    expect(copied).toEqual(await list(to));
    expect(words(await list(to))).toEqual(["Did this drag?", "My own?", "Did this drag?", "Who did it?", "Did you guess?"]);
    expect((await list(to)).every((question) => question.answers.length === 0)).toBe(true);
    expect((await copy(to, from))[0]).toBe(200);
    expect(await list(to)).toHaveLength(5);
    expect(await list(from)).toHaveLength(4);
  });

  it("copies once when asked twice at once", async () => {
    const [from, to] = [await link(), await link()];
    await ask(from, "one", "Why?");
    expect((await Promise.all([copy(to, from), copy(to, from)])).map(([status]) => status)).toEqual([200, 200]);
    expect(await list(to)).toHaveLength(1);
  });

  it("copies all or none at the limit of 20", async () => {
    const [from, to] = [await link(), await link()];
    for (let i = 0; i < 3; i++) await ask(from, null, `From ${i}`);
    for (let i = 0; i < 18; i++) await ask(to, null, `To ${i}`);
    expect(await copy(to, from)).toEqual([409, { error: "That would be more than 20 questions, so none were copied. Remove some and try again." }]);
    expect(await list(to)).toHaveLength(18);
    await ask(to, null, "From 0");
    await request("DELETE", `/api/share-questions/${(await list(to))[0].id}`);
    expect((await copy(to, from))[0]).toBe(200);
    expect(await list(to)).toHaveLength(20);
  });

  it("keeps a question whose chapter this link doesn't have, says so, and never asks it", async () => {
    const draft = await link("p", await milestone());
    db.raw.exec("INSERT INTO chapters (id, project_id, title, position, created_at, updated_at) VALUES ('new', 'p', 'New', 3, '', '')");
    const live = await link();
    await ask(live, "new", "About the new one?");
    await ask(live, "one", "About the first?");
    expect((await copy(draft, live))[0]).toBe(200);
    const [asked, not] = await list(draft);
    expect(asked).toMatchObject({ body: "About the first?", asked: true });
    expect(not).toMatchObject({ body: "About the new one?", chapter_title: "New", asked: false });
    for (const id of ["one", "two", "three"]) expect(await shown(draft, id)).not.toContain("About the new one?");
    expect(await reply(answer(draft, not.id))).toEqual([404, NOT_ASKED]);
    expect(await reply(request("PATCH", `/api/share-questions/${not.id}`, { chapterId: "two" }))).toMatchObject([200, { asked: true }]);
    expect(await shown(draft, "two")).toEqual(["About the new one?"]);
  });

  it("copies from a revoked link but not to one, and never from another novel's", async () => {
    const [from, to, foreign] = [await link(), await link(), await link("other")];
    await ask(from, "one", "Why?");
    await ask(foreign, "elsewhere", "Secret?");
    await request("DELETE", `/api/shares/${from.id}`);
    expect((await copy(to, from))[0]).toBe(200);
    expect(words(await list(to))).toEqual(["Why?"]);
    expect(await copy(to, foreign)).toEqual([404, { error: "Review link not found" }]);
    expect((await copy(from, to))[0]).toBe(409);
    for (const fromShareId of [undefined, "", 4]) {
      expect((await request("POST", `/api/shares/${to.id}/questions/copy`, { fromShareId })).status).toBe(400);
    }
    expect((await request("POST", `/api/shares/${to.id}/questions/copy`, { fromShareId: "none" })).status).toBe(404);
  });
});

describe("what a reader is sent", () => {
  it("is only the questions for the chapter opened, and the end of the book's with the last one", async () => {
    for (const milestoneId of [undefined, await milestone()]) {
      const share = await link("p", milestoneId);
      await ask(share, null, "END?");
      await ask(share, "one", "ONE?");
      await ask(share, "three", "THREE?");
      expect(await shown(share, "one")).toEqual(["ONE?"]);
      expect(await shown(share, "two")).toEqual([]);
      expect(await shown(share, "three")).toEqual(["THREE?", "END?"]);
      const book = await (await request("GET", `/api/share/${share.token}`)).text();
      expect(book).not.toMatch(/END|ONE|THREE|question/);
    }
  });

  it("works out the last chapter for the kind of link", async () => {
    const draft = await link("p", await milestone());
    const live = await link();
    for (const share of [draft, live]) await ask(share, null, "END?");
    await request("DELETE", "/api/chapters/three");
    expect(await shown(live, "two")).toEqual(["END?"]);
    expect((await request("GET", `/api/share/${live.token}/chapters/three`)).status).toBe(404);
    expect(await shown(draft, "two")).toEqual([]);
    expect(await shown(draft, "three")).toEqual(["END?"]);
    // A new order only changes the live book.
    db.raw.exec("UPDATE chapters SET position = 9 WHERE id = 'one'");
    expect(await shown(live, "one")).toEqual(["END?"]);
    expect(await shown(live, "two")).toEqual([]);
    expect(await shown(draft, "one")).toEqual([]);
  });

  it("never holds another question, an answer, a name or a key, whatever they send", async () => {
    const share = await link();
    const first = await ask(share, "one", "ONE?");
    const later = await ask(share, "two", "LATER?");
    await ask(share, null, "END?");
    await answer(share, first, "SECRET", SAM, "SAMUEL");
    await answer(share, later, "SECRET", SAM, "SAMUEL");
    const replies = [
      await request("GET", `/api/share/${share.token}`),
      await request("GET", `/api/share/${share.token}/chapters/one`),
      await request("GET", `/api/share/${share.token}/chapters/none`),
      await answer(share, first, "Mine", KIM),
      await answer(share, first, "Changed", KIM),
      await answer(share, first, ""),
      await answer(share, "none"),
      await request("GET", `/api/share/${share.token}/questions/${first}/answer`),
      await request("GET", `/api/share/${share.token}/questions`),
    ];
    for (const response of replies) {
      const text = await response.text();
      expect(text).not.toMatch(/SECRET|SAMUEL|LATER|END\?/);
      for (const hidden of [SAM, KIM, later]) expect(text).not.toContain(hidden);
    }
  });
});

describe("answering", () => {
  it("keeps each reader's answer, and lets the same key change its own", async () => {
    const share = await link();
    const question = await ask(share, "one", "Why?");
    expect(await reply(answer(share, question, "Because", SAM, "Sam"))).toEqual([200, { ok: true }]);
    expect(await reply(answer(share, question, "Dunno", KIM))).toEqual([200, { ok: true }]);
    await request("PATCH", `/api/share-questions/${question}/answers`, { key: SAM, answer: saysNow(question), resolved: true });
    // The same words again, under another name, are still dealt with. New words aren't.
    expect(await reply(answer(share, question, "Because", SAM, "Samuel"))).toEqual([200, { ok: true }]);
    expect((await list(share))[0].answers[0]).toMatchObject({ display_name: "Samuel", resolved_at: expect.any(String) });
    expect(await reply(answer(share, question, "Because of Tom", SAM.toUpperCase()))).toEqual([200, { ok: true }]);
    expect((await list(share))[0].answers).toMatchObject([
      { answer_key: SAM, display_name: "", body: "Because of Tom", resolved_at: null }, { answer_key: KIM, body: "Dunno" },
    ]);
  });

  it("refuses a bad key, and answers that are empty or too long", async () => {
    const share = await link();
    const question = await ask(share, "one", "Why?");
    for (const key of ["", "sam", 7, null, `${SAM}0`]) expect((await answer(share, question, "Yes", key)).status).toBe(400);
    expect((await request("PUT", `/api/share/${share.token}/questions/${question}/answer`, { question: "Why?", body: "Yes" })).status).toBe(400);
    expect((await request("PUT", `/api/share/${share.token}/questions/${question}/answer`, { key: SAM, body: "Yes" })).status).toBe(400);
    for (const body of ["", " \n", "x".repeat(2001), 3]) expect((await answer(share, question, body)).status).toBe(400);
    expect((await answer(share, question, "Yes", SAM, 3)).status).toBe(400);
    expect(rows("SELECT * FROM share_answers")).toEqual([]);
    expect((await answer(share, question, "x".repeat(2000), SAM, "n".repeat(100))).status).toBe(200);
    expect((await list(share))[0].answers[0].display_name).toHaveLength(80);
  });

  it("refuses a first answer to words that have changed, without saying what they are now", async () => {
    const share = await link();
    const question = await ask(share, "one", "Did you like Tom?");
    await ask(share, "one", "OTHER?");
    await request("PATCH", `/api/share-questions/${question}`, { body: "NEW?", chapterId: "three" });
    expect(await reply(answer(share, question, "Yes", SAM, "Sam", "Did you like Tom?"))).toEqual([409, REWORDED]);
    expect(JSON.stringify(REWORDED)).not.toMatch(/NEW|OTHER/);
    expect([rows("SELECT * FROM share_answers"), rows("SELECT * FROM share_answer_writes")]).toEqual([[], []]);
    expect((await answer(share, question, "Yes", SAM, "Sam", "NEW?")).status).toBe(200);
    // Once this reader has answered, a change goes through whatever their page shows. Another reader's first doesn't.
    expect((await answer(share, question, "No", SAM, "Sam", "Did you like Tom?")).status).toBe(200);
    expect(await reply(answer(share, question, "No", KIM, "", "Did you like Tom?"))).toEqual([409, REWORDED]);
    // An answer the author deleted is a first answer again.
    await request("DELETE", `/api/share-questions/${question}/answers`, { key: SAM, answer: saysNow(question) });
    await request("PATCH", `/api/share-questions/${question}`, { body: "NEWER?" });
    expect(await reply(answer(share, question, "No", SAM, "Sam", "NEW?"))).toEqual([409, REWORDED]);
  });

  it("refuses when the words change as the answer is being kept", async () => {
    const share = await link();
    const question = await ask(share, "one", "Old words?");
    before(/^INSERT INTO share_answer_writes/, () => db.raw.prepare("UPDATE share_questions SET body = 'New words?' WHERE id = ?").run(question));
    expect(await reply(answer(share, question))).toEqual([409, REWORDED]);
    expect([rows("SELECT * FROM share_answers"), rows("SELECT * FROM share_answer_writes")]).toEqual([[], []]);
    expect(await reply(answer(share, question))).toEqual([200, { ok: true }]);
  });

  it("can't tell another link's question from one that doesn't exist", async () => {
    const share = await link();
    const [second, foreign, revoked] = [await link(), await link("other"), await link()];
    const ids = [await ask(second, "one", "A?"), await ask(foreign, null, "B?"), await ask(revoked, "one", "C?")];
    await request("DELETE", `/api/shares/${revoked.id}`);
    for (const id of [...ids, "none"]) expect(await reply(answer(share, id))).toEqual([404, NOT_ASKED]);
    for (const id of [ids[2], "none"]) expect(await reply(answer(revoked, id))).toEqual([404, { error: "Review link not found" }]);
    expect(rows("SELECT * FROM share_answers")).toEqual([]);
    expect(rows("SELECT * FROM share_answer_writes")).toEqual([]);
  });

  it("keeps nothing when the link is revoked or the novel deleted at the same moment", async () => {
    const share = await link();
    const question = await ask(share, "one", "Why?");
    before(/^INSERT INTO share_answer_writes/, () => db.raw.exec("UPDATE projects SET deleted_at = '2026' WHERE id = 'p'"));
    expect((await answer(share, question)).status).toBe(404);
    db.raw.exec("UPDATE projects SET deleted_at = NULL");
    before(/^INSERT INTO share_answer_writes/, () => db.raw.exec("UPDATE project_shares SET revoked_at = '2026'"));
    expect(await reply(answer(share, question))).toEqual([404, { error: "Review link not found" }]);
    expect(rows("SELECT * FROM share_answers")).toEqual([]);
  });

  it("works while a deleted chapter is still in the link's copy, and again once a live one is restored", async () => {
    const draft = await link("p", await milestone());
    const live = await link();
    const [inCopy, inBook] = [await ask(draft, "one", "Copy?"), await ask(live, "one", "Book?")];
    await request("DELETE", "/api/chapters/one");
    expect(await shown(draft, "one")).toEqual(["Copy?"]);
    expect((await answer(draft, inCopy)).status).toBe(200);
    expect(await reply(answer(live, inBook))).toEqual([404, NOT_ASKED]);
    expect(await list(draft)).toMatchObject([{ asked: true, answers: [{ body: "An answer" }] }]);
    expect(await list(live)).toMatchObject([{ asked: false, chapter_title: "Chapter one", answers: [] }]);
    expect((await request("POST", "/api/chapters/one/restore")).status).toBe(200);
    expect(await shown(live, "one")).toEqual(["Book?"]);
    expect((await answer(live, inBook)).status).toBe(200);
  });

  it("outlasts the milestone it was asked about, and a novel deleted and restored", async () => {
    const milestoneId = await milestone();
    const [draft, live] = [await link("p", milestoneId), await link()];
    for (const share of [draft, live]) await answer(share, await ask(share, "one", "Why?"));
    expect((await request("DELETE", "/api/projects/p")).status).toBe(200);
    expect((await request("GET", `/api/shares/${live.id}/questions`)).status).toBe(404);
    expect((await request("GET", `/api/share/${live.token}/chapters/one`)).status).toBe(404);
    expect((await request("POST", "/api/projects/p/restore")).status).toBe(200);
    expect(await shown(live, "one")).toEqual(["Why?"]);
    expect((await request("DELETE", `/api/milestones/${milestoneId}`)).status).toBe(200);
    for (const share of [draft, live]) expect(await list(share)).toMatchObject([{ body: "Why?", answers: [{ body: "An answer" }] }]);
    expect((await request("GET", `/api/share/${draft.token}/chapters/one`)).status).toBe(404);
    expect(rows("PRAGMA foreign_key_check")).toEqual([]);
  });

  it("logs nothing when storage fails", async () => {
    const share = await link();
    const question = await ask(share, "one", "WORDS?");
    const logged = (["error", "warn", "log", "info"] as const).map((name) => vi.spyOn(console, name).mockImplementation(() => {}));
    db.raw.exec("CREATE TRIGGER broken BEFORE INSERT ON share_answers BEGIN SELECT RAISE(ABORT, 'broken'); END");
    expect((await answer(share, question, "SECRET", SAM, "SAMUEL")).status).toBe(500);
    const text = logged.flatMap((spy) => spy.mock.calls.flat()).map((value) => value instanceof Error ? `${value.message} ${value.stack}` : String(value)).join("\n");
    expect(text).toContain("broken");
    expect(text).not.toMatch(new RegExp(`SECRET|SAMUEL|WORDS|${SAM}`));
  });
});

describe("the hourly limit", () => {
  const LIMITED = { error: "This review link has received a lot of comments. Try again later." };
  const comment = (share: Link) => request("POST", `/api/share/${share.token}/comments`, { chapterId: "one", body: "Nice" });
  const passage = (share: Link) => request("POST", `/api/share/${share.token}/passages`,
    { chapterId: "one", quote: "Text", prefix: "", suffix: " of one.", body: "Nice" });

  it("counts comments, passage comments, answers and changed answers together", async () => {
    const [share, other] = [await link(), await link()];
    const question = await ask(share, "one", "Why?");
    for (let i = 0; i < 10; i++) {
      expect((await comment(share)).status).toBe(201);
      expect((await passage(share)).status).toBe(201);
    }
    expect((await answer(share, question, "Yes", KIM)).status).toBe(200);
    for (let i = 0; i < 29; i++) expect((await answer(share, question, `Changed ${i}`)).status).toBe(200);
    for (const send of [() => answer(share, question, "Once more"), () => answer(share, question, "New", crypto.randomUUID()),
      () => comment(share), () => passage(share)]) expect(await reply(send())).toEqual([429, LIMITED]);
    expect(await reply(answer(share, "none"))).toEqual([404, NOT_ASKED]);
    expect((await list(share))[0].answers.map((row) => row.body)).toEqual(["Yes", "Changed 28"]);
    expect((await comment(other)).status).toBe(201);
    // Deleting an answer doesn't make room, and an hour later there is some.
    await request("DELETE", `/api/share-questions/${question}/answers`, { key: SAM, answer: saysNow(question) });
    expect((await answer(share, question)).status).toBe(429);
    db.raw.exec(`UPDATE share_answer_writes SET created_at = '${ts}'`);
    expect((await answer(share, question)).status).toBe(200);
    expect(rows("SELECT * FROM share_answer_writes")).toHaveLength(1);
  });

  it("holds when answers are sent at the same moment", async () => {
    const share = await link();
    const question = await ask(share, "one", "Why?");
    const statuses = await Promise.all(Array.from({ length: 60 }, async (_, i) => (await answer(share, question, `Take ${i}`)).status));
    expect(statuses.filter((status) => status === 200)).toHaveLength(50);
    expect(statuses.filter((status) => status === 429)).toHaveLength(10);
  });
});

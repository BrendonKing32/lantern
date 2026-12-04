import { beforeEach, describe, expect, it } from "vitest";
import worker, { type Env } from "../index";
import { memoryR2, sqliteD1 } from "../testing/d1";
import type { Submission, SubmissionsDue } from "../../shared/types";

let db: ReturnType<typeof sqliteD1>;
let bucket: ReturnType<typeof memoryR2>;
let env: Env;
const ts = "2026-01-01T00:00:00.000Z";

beforeEach(() => {
  db = sqliteD1();
  bucket = memoryR2();
  env = { DB: db, BUCKET: bucket, ASSETS: { fetch: async () => new Response() }, DEV_BYPASS: "true" } as unknown as Env;
  db.raw.exec(`INSERT INTO projects (id, title, created_at, updated_at) VALUES
    ('p', 'Book', '${ts}', '${ts}'), ('q', 'Other book', '${ts}', '${ts}'), ('arch', 'Archived', '${ts}', '${ts}'), ('gone', 'Trashed', '${ts}', '${ts}');
    UPDATE projects SET archived_at = '${ts}' WHERE id = 'arch';
    UPDATE projects SET deleted_at = '${ts}' WHERE id = 'gone';
    INSERT INTO milestones (id, project_id, name, note, created_at, complete) VALUES
      ('m', 'p', 'Draft 3', '', '${ts}', 1), ('m-half', 'p', 'Unfinished', '', '${ts}', 0), ('m-other', 'q', 'Theirs', '', '${ts}', 1);`);
});

const request = (method: string, path: string, payload?: unknown) => worker.fetch(
  new Request(`https://lantern.test${path}`, {
    method, headers: payload === undefined ? {} : { "content-type": "application/json" },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  }), env,
);
const json = async <T,>(res: Response | Promise<Response>) => await (await res).json() as T;
const recipient = async (fields: Record<string, unknown> = {}, project = "p") =>
  (await json<{ id: string }>(request("POST", `/api/projects/${project}/recipients`, { name: "Ada Agent", ...fields }))).id;
const letter = async (kind: string, name: string, content: string) => {
  const l = await json<{ id: string }>(request("POST", "/api/projects/p/letters", { kind, name }));
  if (content) await request("PUT", `/api/letters/${l.id}/text`, { content, base_version: 0 });
  return l.id;
};
const record = (fields: Record<string, unknown>, check = false) =>
  request("POST", `/api/projects/p/submissions${check ? "?check=1" : ""}`, { sent_on: "2026-03-03", ...fields });
const recorded = async (fields: Record<string, unknown>) => {
  const res = await record(fields);
  expect(res.status).toBe(201);
  return (await res.json() as { submission: Submission; warnings: string[] });
};
const reply = (id: string, kind: string, on_day: string, extra: Record<string, unknown> = {}) =>
  request("POST", `/api/submissions/${id}/replies`, { kind, on_day, ...extra });
const list = () => json<Submission[]>(request("GET", "/api/projects/p/submissions"));

describe("recording submissions", () => {
  it("defaults the reply due date from the recipient, and copies the milestone's name", async () => {
    const r = await recipient({ response_days: 56, exclusive: true });
    const { submission } = await recorded({ recipient_id: r, milestone_id: "m", sample: "First 3 chapters" });
    expect(submission).toMatchObject({
      recipient_name: "Ada Agent", sent_on: "2026-03-03", reply_due: "2026-04-28", exclusive: true,
      milestone_id: "m", milestone_name: "Draft 3", milestone_deleted: false, sample: "First 3 chapters", status: "waiting",
    });
    const none = await recipient({ name: "Prize", kind: "competition" });
    expect((await recorded({ recipient_id: none })).submission.reply_due).toBeNull();
    expect((await recorded({ recipient_id: r, reply_due: null })).submission.reply_due).toBeNull();
  });

  it("refuses an unfinished or another novel's milestone, and a bad recipient or day", async () => {
    const r = await recipient();
    expect((await record({ recipient_id: r, milestone_id: "m-half" })).status).toBe(404);
    expect((await record({ recipient_id: r, milestone_id: "m-other" })).status).toBe(404);
    expect((await record({ recipient_id: await recipient({}, "q") })).status).toBe(404);
    expect((await record({ recipient_id: r, sent_on: "3 March" })).status).toBe(400);
  });

  it("keeps a sent copy of each letter, and refuses an empty one", async () => {
    const r = await recipient();
    const q = await letter("query", "Query letter", "Dear Ada, *please*.");
    const s = await letter("synopsis", "Synopsis", "Mara returns.");
    const bio = await letter("other", "Bio", "I live by the sea.");
    const { submission } = await recorded({ recipient_id: r, letter_ids: [q, s, bio] });
    const sent = db.raw.prepare("SELECT id, letter_id, reason FROM letter_snapshots WHERE reason = 'sent'").all() as { id: string; letter_id: string }[];
    expect(sent).toHaveLength(3);
    expect(submission.query_snapshot_id).toBe(sent.find((x) => x.letter_id === q)!.id);
    expect(submission.synopsis_snapshot_id).toBe(sent.find((x) => x.letter_id === s)!.id);
    expect(submission.other_snapshot_ids).toEqual([sent.find((x) => x.letter_id === bio)!.id]);
    expect(submission.sent_letters.map((l) => [l.name, l.kind, l.letter_id])).toEqual([
      ["Query letter", "query", q], ["Synopsis", "synopsis", s], ["Bio", "other", bio],
    ]);
    // Later edits don't change what was sent.
    await request("PUT", `/api/letters/${q}/text`, { content: "Changed.", base_version: 1 });
    const copy = await json<{ content: string }>(request("GET", `/api/letters/${q}/history/${submission.query_snapshot_id}`));
    expect(copy.content).toBe("Dear Ada, *please*.");

    const empty = await letter("other", "Pitch", "");
    const res = await record({ recipient_id: r, letter_ids: [q, empty] });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "Pitch is empty." });
  });

  it("records nothing when a letter's copy fails", async () => {
    const r = await recipient();
    const q = await letter("query", "Query letter", "Dear Ada.");
    const s = await letter("synopsis", "Synopsis", "Mara returns.");
    bucket.failPuts = new RegExp(`/letters/${s}/history/`);
    const res = await record({ recipient_id: r, letter_ids: [q, s] });
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ error: "Couldn't keep a copy of Synopsis, so the submission wasn't recorded. Try again." });
    expect(await list()).toEqual([]);
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM letter_snapshots WHERE reason = 'sent'").get()).toEqual({ n: 0 });
  });

  it("warns about an exclusive elsewhere, an open submission and an earlier no, and ?check=1 records nothing", async () => {
    const a = await recipient({ name: "Ada", exclusive: true, response_days: 30 });
    const b = await recipient({ name: "Bea" });
    await recorded({ recipient_id: a });
    const first = await recorded({ recipient_id: b, sent_on: "2026-01-10" });
    await reply(first.submission.id, "rejection", "2026-02-01");
    const check = await record({ recipient_id: b }, true);
    expect(check.status).toBe(200);
    expect((await check.json() as { warnings: string[] }).warnings).toEqual([
      "Ada has this novel on exclusive until 2 April 2026.",
      "Bea replied no on 1 February 2026.",
    ]);
    expect(await list()).toHaveLength(2);
    expect((await recorded({ recipient_id: a })).warnings).toEqual(["Ada already has this novel, sent on 3 March 2026."]);
  });

  it("keeps the status in step with replies, nudges and follow-ups", async () => {
    const r = await recipient({ response_days: 56 });
    const { submission } = await recorded({ recipient_id: r });
    const nudged = await json<Submission>(reply(submission.id, "nudge", "2026-05-01"));
    expect(nudged).toMatchObject({ status: "waiting", reply_due: "2026-05-29" });
    expect(await json<Submission>(reply(submission.id, "nudge", "2026-05-02", { reply_due: "2026-06-30" }))).toMatchObject({ reply_due: "2026-06-30" });
    const asked = await json<Submission>(reply(submission.id, "request", "2026-05-10", { note: "Asked for the full" }));
    expect(asked.status).toBe("requested");
    expect((await reply(submission.id, "rejection", "2026-05-10", { reply_due: "2026-06-01" })).status).toBe(400);

    const other = await recipient({ name: "Other" });
    expect((await record({ recipient_id: other, follows_id: submission.id })).status).toBe(409);
    const followUp = await recorded({ recipient_id: r, follows_id: submission.id, sample: "Full manuscript" });
    expect((await list()).find((s) => s.id === submission.id)?.status).toBe("answered");
    // Deleting the follow-up puts the request back.
    expect((await request("DELETE", `/api/submissions/${followUp.submission.id}`)).status).toBe(200);
    expect((await list()).find((s) => s.id === submission.id)?.status).toBe("requested");
    // Deleting a reply recomputes too.
    const withReplies = (await list()).find((s) => s.id === submission.id)!;
    const request_ = withReplies.replies.find((x) => x.kind === "request")!;
    expect(await json<Submission>(request("DELETE", `/api/replies/${request_.id}`))).toMatchObject({ status: "waiting" });
    expect(await json<Submission>(reply(submission.id, "offer", "2026-06-01"))).toMatchObject({ status: "offer" });
  });

  it("lets only the dates, exclusive, sample and note change", async () => {
    const r = await recipient();
    const { submission } = await recorded({ recipient_id: r });
    expect(await json<Submission>(request("PATCH", `/api/submissions/${submission.id}`, { sent_on: "2026-03-04", reply_due: null, exclusive: true, sample: "First 50 pages", note: "Via form" })))
      .toMatchObject({ sent_on: "2026-03-04", reply_due: null, exclusive: true, sample: "First 50 pages", note: "Via form" });
    for (const field of ["recipient_id", "milestone_id", "letter_ids"]) {
      expect((await request("PATCH", `/api/submissions/${submission.id}`, { [field]: "x" })).status).toBe(400);
    }
  });

  it("deletes a submission with its replies", async () => {
    const r = await recipient();
    const { submission } = await recorded({ recipient_id: r });
    await reply(submission.id, "nudge", "2026-04-01");
    expect((await request("DELETE", `/api/submissions/${submission.id}`)).status).toBe(200);
    expect(await list()).toEqual([]);
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM submission_replies WHERE deleted_at IS NULL").get()).toEqual({ n: 0 });
  });

  it("counts overdue and to-send per novel for the shelf, skipping archived and deleted novels", async () => {
    const r = await recipient({ response_days: 10 });
    await recorded({ recipient_id: r, sent_on: "2026-03-01" }); // due 11 March
    const asked = await recorded({ recipient_id: r, sent_on: "2026-03-20" });
    await reply(asked.submission.id, "request", "2026-03-25");
    for (const project of ["arch", "gone"]) {
      db.raw.prepare(`INSERT INTO recipients (id, project_id, kind, name, position, created_at, updated_at) VALUES (?, ?, 'agent', 'X', 0, ?, ?)`).run(`r-${project}`, project, ts, ts);
      db.raw.prepare(`INSERT INTO submissions (id, project_id, recipient_id, sent_on, reply_due, created_at, updated_at) VALUES (?, ?, ?, '2026-01-01', '2026-01-02', ?, ?)`).run(`s-${project}`, project, `r-${project}`, ts, ts);
    }
    expect(await json<SubmissionsDue[]>(request("GET", "/api/submissions/due?today=2026-04-01"))).toEqual([{ project_id: "p", overdue: 1, to_send: 1 }]);
    expect(await json<SubmissionsDue[]>(request("GET", "/api/submissions/due?today=2026-03-05"))).toEqual([{ project_id: "p", overdue: 0, to_send: 1 }]);
    expect((await request("GET", "/api/submissions/due")).status).toBe(400);
  });

  it("refuses to delete a recipient or letter a submission uses", async () => {
    const r = await recipient();
    const q = await letter("query", "Query letter", "Dear Ada.");
    const unused = await letter("other", "Bio", "Me.");
    await recorded({ recipient_id: r, letter_ids: [q] });
    const res = await request("DELETE", `/api/recipients/${r}`);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "Ada Agent has submissions recorded. Mark them Closed to submissions instead." });
    const l = await request("DELETE", `/api/letters/${q}`);
    expect(l.status).toBe(409);
    expect(await l.json()).toMatchObject({ error: "Query letter was sent with a submission; its History copy is part of that record. Rename it instead." });
    expect((await request("DELETE", `/api/letters/${unused}`)).status).toBe(200);
  });

  it("keeps a submission's milestone name after the milestone is deleted", async () => {
    const r = await recipient();
    await recorded({ recipient_id: r, milestone_id: "m" });
    expect((await request("DELETE", "/api/milestones/m")).status).toBe(200);
    expect((await list())[0]).toMatchObject({ milestone_id: "m", milestone_name: "Draft 3", milestone_deleted: true });
  });
});

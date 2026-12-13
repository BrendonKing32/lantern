import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Recipient, Submission } from "../../shared/types";
import { OfferChecklist, SubmissionBoard } from "./SubmissionsTab";

const submission = (over: Partial<Submission> = {}): Submission => ({
  id: "s", project_id: "p", recipient_id: "r", recipient_name: "Literary Agency X", follows_id: null,
  sent_on: "2026-03-03", reply_due: "2026-04-28", exclusive: false, milestone_id: "m", milestone_name: "Draft 3",
  milestone_deleted: false, sample: "First 3 chapters", query_snapshot_id: "a", synopsis_snapshot_id: "b",
  other_snapshot_ids: [], note: "", status: "waiting", created_at: "", updated_at: "", replies: [], sent_letters: [], ...over,
});

const noop = () => {};
const board = (list: Submission[], locked = false, recipients = new Map<string, Recipient>()) => renderToStaticMarkup(
  <SubmissionBoard list={list} today="2026-05-03" locked={locked} recipients={recipients}
    onReply={noop} onNudge={noop} onChangeDate={noop} onRecordSending={noop} onDeleteReply={noop} onDelete={noop}
    onOpenMilestone={noop} onOpenCopy={noop} onExportSample={noop} />,
);

describe("Submissions tab", () => {
  it("shows Overdue and To send only when there's something in them", () => {
    const asked = submission({ id: "asked", status: "requested", recipient_name: "Bea", replies: [{ id: "x", submission_id: "asked", kind: "request", on_day: "2026-05-02", note: "Asked for the full", created_at: "" }] });
    const html = board([submission(), asked]);
    expect(html).toContain("Overdue");
    expect(html).toContain("Record a reply");
    expect(html).toContain("Nudged");
    expect(html).toContain("Change date");
    expect(html).toContain("To send");
    expect(html).toContain("Record sending");
    const quiet = board([submission({ reply_due: "2026-09-01" })]);
    expect(quiet).not.toContain("Overdue");
    expect(quiet).not.toContain("To send");
  });

  it("lists submissions with what went, status, latest note and totals, follow-ups under their request", () => {
    const first = submission({ status: "answered", replies: [{ id: "x", submission_id: "s", kind: "request", on_day: "2026-04-01", note: "Loved the voice", created_at: "" }] });
    const followUp = submission({ id: "f", follows_id: "s", sent_on: "2026-04-05", sample: "Full manuscript", query_snapshot_id: null, synopsis_snapshot_id: null });
    const html = board([followUp, first]);
    expect(html).toContain("Draft 3 · query, synopsis, first 3 chapters");
    expect(html).toContain("Sent what was asked");
    expect(html).toContain("Loved the voice");
    expect(html).toContain("2 sent · 1 waiting · 1 sent what was asked");
    expect(html).toContain("submission is-follow-up");
    expect(html.indexOf("first 3 chapters")).toBeLessThan(html.indexOf("full manuscript"));
  });

  it("says the no-reply-means-no deadline, and refuses changes offline", () => {
    const recipients = new Map([["r", { id: "r", no_reply_means_no: true } as Recipient]]);
    const html = board([submission()], true, recipients);
    expect(html).toMatch(/No reply by 28 April( 2026)? means no/);
    expect(html).toMatch(/disabled=""[^>]*>Record a reply/);
    expect(html).toMatch(/disabled=""[^>]*>Nudged/);
  });

  it("explains itself when nothing has been sent", () => {
    expect(board([])).toContain("Nothing sent yet.");
  });

  it("lists the other open submissions after an offer", () => {
    const html = renderToStaticMarkup(<OfferChecklist others={[submission({ recipient_name: "Bea" }), submission({ id: "no", recipient_name: "Cy", status: "rejected" })]} onTold={async () => {}} onClose={noop} />);
    expect(html).toContain("Agents expect to hear about an offer. Tell them, then mark each one.");
    expect(html).toContain("Bea");
    expect(html).not.toContain("Cy");
    expect(html).toContain("Told them");
  });
});

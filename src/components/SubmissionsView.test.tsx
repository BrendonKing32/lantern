import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Recipient } from "../../shared/types";
import { RecipientForm, WhereToSubmit } from "./SubmissionsView";

const recipient = (over: Partial<Recipient> = {}): Recipient => ({
  id: "r", project_id: "p", kind: "agent", name: "Ada Agent", organisation: "Lit Co", submit_at: "",
  wants_query: true, wants_synopsis: true, sample_unit: "chapters", sample_amount: 3, response_days: 56,
  no_reply_means_no: false, exclusive: false, closed: false, notes: "", position: 0, created_at: "", updated_at: "", ...over,
});
const where = (recipients: Recipient[], locked = false) => renderToStaticMarkup(
  <WhereToSubmit recipients={recipients} locked={locked} error={null} onAdd={() => {}} onCopy={() => {}} onOpen={() => {}} onReorder={() => {}} />,
);

describe("where to submit", () => {
  it("lists name, organisation, kind and what they want", () => {
    const html = where([recipient()]);
    expect(html).toContain("Ada Agent");
    expect(html).toContain("Lit Co · Agent");
    expect(html).toContain("Query, synopsis, first 3 chapters · usually 8 weeks");
    expect(html).toContain('aria-label="Reorder Ada Agent"');
  });

  it("dims closed recipients and says so", () => {
    const html = where([recipient({ closed: true })]);
    expect(html).toContain("recipient is-closed");
    expect(html).toContain("Closed to submissions");
  });

  it("links only https and email addresses", () => {
    expect(where([recipient({ submit_at: "https://lit.example/q" })])).toContain('href="https://lit.example/q"');
    expect(where([recipient({ submit_at: "q@lit.example" })])).toContain('href="mailto:q@lit.example"');
    const plain = where([recipient({ submit_at: "http://lit.example" })]);
    expect(plain).not.toContain("<a ");
    expect(plain).toContain("http://lit.example");
  });

  it("explains itself when empty", () => {
    expect(where([])).toContain("Keep the agents, publishers and magazines you might send this novel to.");
  });

  it("refuses changes offline", () => {
    const html = where([recipient()], true);
    expect(html).toContain("Changing the list needs a connection.");
    expect(html).toMatch(/disabled=""[^>]*>Add<\/button>/);
    expect(html).toMatch(/disabled=""[^>]*>Copy from another novel/);
  });
});

describe("recipient form", () => {
  const form = (r: Recipient | null, locked = false) => renderToStaticMarkup(
    <RecipientForm recipient={r} locked={locked} onClose={() => {}} onSave={async () => true} onDelete={() => {}} />,
  );

  it("has every field, with the sample as a unit and an amount", () => {
    const html = form(recipient());
    for (const label of ["Kind", "Name", "Agency or imprint", "Where to submit", "Query letter", "Synopsis", "Sample", "How many",
      "Usually replies in", "No reply means no", "Wants an exclusive", "Closed to submissions", "Notes", "Remove"]) {
      expect(html).toContain(label);
    }
    expect(html).toMatch(/<option value="chapters" selected="">/);
    expect(html).toContain('value="3"');
    // 56 days reads as 8 weeks.
    expect(html).toContain('value="8"');
    expect(html).toMatch(/<option value="weeks" selected="">/);
  });

  it("hides the amount without a sample, and offers no Remove when adding", () => {
    const html = form(null);
    expect(html).not.toContain("How many");
    expect(html).not.toContain("Remove");
    expect(html).toContain("Add to where to submit");
  });

  it("is read-only offline", () => {
    const html = form(recipient(), true);
    expect(html).toContain('<fieldset disabled=""');
    expect(html).toContain("Changing the list needs a connection.");
  });
});

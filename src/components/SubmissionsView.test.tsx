import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Recipient } from "../../shared/types";
import { recipientContact, recipientWants, SubmissionsView } from "./SubmissionsView";

const recipient: Recipient = {
  id: "r", project_id: "p", kind: "agent", name: "Mira", organisation: "Mira Agency",
  submit_at: "", wants_query: true, wants_synopsis: true, sample_unit: "chapters", sample_amount: 3,
  response_days: 56, no_reply_means_no: false, exclusive: false, closed: false, notes: "", position: 0,
  created_at: "", updated_at: "",
};

describe("submission recipients view", () => {
  it("shows the step-one tab selected while later steps are not available", () => {
    const html = renderToStaticMarkup(createElement(SubmissionsView, { projectId: "p", offline: false }));
    expect(html).toContain('aria-label="Submissions sections"');
    expect(html).toContain("Where to submit");
    expect(html).toContain('aria-selected="true"');
    expect(html).toContain("Query and synopsis");
    expect(html).toContain("Loading submission contacts");
  });

  it("summarizes requested materials and response times", () => {
    expect(recipientWants(recipient)).toBe("Query, Synopsis, 3 chapters · usually 8 weeks");
    expect(recipientWants({ ...recipient, wants_query: false, wants_synopsis: false, sample_unit: "", sample_amount: null, response_days: 9 }))
      .toBe("No materials specified · usually 9 days");
  });

  it("links only HTTPS websites and email addresses", () => {
    expect(recipientContact("https://example.test/guidelines")).toEqual({
      href: "https://example.test/guidelines", label: "https://example.test/guidelines",
    });
    expect(recipientContact("editor@example.test")).toEqual({
      href: "mailto:editor@example.test", label: "editor@example.test",
    });
    expect(recipientContact("http://example.test")).toBeNull();
    expect(recipientContact("javascript:alert(1)")).toBeNull();
    expect(recipientContact("******example.test")).toBeNull();
    expect(recipientContact("editor@example.test?subject=anything")).toEqual({
      href: "mailto:editor@example.test%3Fsubject%3Danything", label: "editor@example.test?subject=anything",
    });
  });
});

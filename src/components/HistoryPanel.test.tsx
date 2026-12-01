import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { HistoryPanel } from "./HistoryPanel";

const render = (noun: "chapter" | "letter") => renderToStaticMarkup(
  <HistoryPanel
    documentId="d"
    title="Title"
    noun={noun}
    listHistory={() => new Promise(() => {})}
    readSnapshot={() => new Promise(() => {})}
    currentText={() => ""}
    canRestore
    onRestore={() => {}}
    onClose={() => {}}
  />,
);

describe("history panel", () => {
  it("tells a chapter's writer every occasion a copy is kept", () => {
    const html = render("chapter");
    expect(html).toContain("a whole-book replacement or accepting an AI draft");
  });

  it("describes a letter's copies without the chapter-only occasions", () => {
    const html = render("letter");
    expect(html).toContain("before keeping this device&#x27;s version over another");
    expect(html).not.toContain("whole-book replacement");
    expect(html).not.toContain("AI draft");
  });
});

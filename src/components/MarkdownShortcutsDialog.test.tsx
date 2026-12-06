import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MarkdownShortcutsDialog } from "./MarkdownShortcutsDialog";

describe("Markdown shortcuts reference", () => {
  it("lists editor shortcuts with examples and access instructions", () => {
    const html = renderToStaticMarkup(<MarkdownShortcutsDialog onClose={() => {}} />);
    expect(html).toContain("Markdown shortcuts");
    expect(html).toContain("Cmd/Ctrl+K");
    expect(html).toContain("Cmd/Ctrl+Alt+1–6");
    expect(html).toContain("Cmd/Ctrl+Shift+Enter");
    expect(html).toContain("Underline uses HTML");
    expect(html).toContain("also opens the browser&#x27;s developer tools");
  });
});

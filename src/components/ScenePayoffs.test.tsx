import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MAX_PAYOFFS } from "../../shared/payoffs";
import type { Payoff } from "../../shared/types";
import { ScenePayoffsEditor } from "./ScenePayoffs";

const item = (id: string, name: string): Payoff => ({ id, project_id: "p", name, note: "", left_open: false, created_at: "", updated_at: "" });
const render = (over: Partial<Parameters<typeof ScenePayoffsEditor>[0]> = {}) => renderToStaticMarkup(<ScenePayoffsEditor
  payoffs={[item("k", "The key"), item("l", "The lie")]} marks={[{ id: "l", role: "pay" }]} planted={new Set()}
  offline={false} busy={false} onChange={() => {}} onAdd={async () => {}} {...over} />);

describe("the card editor's plants and payoffs", () => {
  it("has a line for each item the card carries, and offers the rest", () => {
    const html = render();
    expect(html).toContain('aria-label="What this scene does for The lie"');
    expect(html).toContain('<option value="pay" selected="">Pays off</option>');
    expect(html).not.toContain("What this scene does for The key");
    expect(html).toContain('<option value="k">The key</option>');
    expect(html).not.toContain('<option value="l">');
  });

  it("says why one can't be added offline, at the limit, or when the list didn't load", () => {
    expect(render({ offline: true })).toContain("Reconnect to add one.");
    const full = render({ payoffs: Array.from({ length: MAX_PAYOFFS }, (_, i) => item(`k${i}`, `Clue ${i}`)) });
    expect(full).toContain("This novel has 200 plants and payoffs, the most it can hold.");
    expect(full).not.toContain("Add one</button>");
    expect(full).toContain("Choose one from this novel");
    const missing = render({ payoffs: null });
    expect(missing).toContain("Plants and payoffs didn&#x27;t load.");
    expect(missing).not.toContain("<select");
  });
});

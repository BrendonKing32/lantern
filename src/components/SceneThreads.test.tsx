import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MAX_THREADS } from "../../shared/plotThreads";
import type { PlotThread } from "../../shared/types";
import { SceneThreadsEditor } from "./SceneThreads";

const thread = (id: string, name: string): PlotThread => ({ id, project_id: "p", name, note: "", position: 0, created_at: "", updated_at: "" });
const render = (over: Partial<Parameters<typeof SceneThreadsEditor>[0]> = {}) => renderToStaticMarkup(<SceneThreadsEditor
  threads={[thread("a", "The debt"), thread("b", "Mara and Tom")]} tags={[{ id: "b", resolves: true }]}
  offline={false} busy={false} onChange={() => {}} onAdd={async () => {}} {...over} />);

describe("the card editor's threads", () => {
  it("offers Resolves it here beside ticked threads only", () => {
    const html = render();
    expect(html.match(/type="checkbox"/g)).toHaveLength(3);
    expect(html).toContain('aria-label="Resolves it here: Mara and Tom"');
    expect(html).not.toContain("Resolves it here: The debt");
  });

  it("says why a thread can't be added offline, at the limit, or when the list didn't load", () => {
    expect(render({ offline: true })).toContain("Reconnect to add a thread.");
    const full = render({ threads: Array.from({ length: MAX_THREADS }, (_, i) => thread(`t${i}`, `Thread ${i}`)) });
    expect(full).toContain("This novel has 50 threads, the most it can hold.");
    expect(full).not.toContain("Add a thread");
    const missing = render({ threads: null });
    expect(missing).toContain("Threads didn&#x27;t load.");
    expect(missing).not.toContain("checkbox");
  });
});

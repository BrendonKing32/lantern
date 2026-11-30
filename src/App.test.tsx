import { renderToStaticMarkup } from "react-dom/server";
import { prerenderToNodeStream } from "react-dom/static";
import { describe, expect, it, vi } from "vitest";
import type { Route } from "./router";

const state = vi.hoisted(() => ({ route: {} as Route }));

vi.mock("./router", () => ({ useRoute: () => state.route }));
vi.mock("./components/Changelog", () => ({ Changelog: () => "Changelog" }));
vi.mock("./components/ProjectList", () => ({ ProjectList: () => "Shelf" }));
vi.mock("./components/ProjectView", () => ({ ProjectView: () => "Project" }));
vi.mock("./components/PublicShareView", () => ({ PublicShareView: () => "Shared project" }));
vi.mock("./components/SyncNotice", () => ({ SyncNotice: () => "Sync notice" }));

import { App, OpenFailed } from "./App";

describe("app routing", () => {
  it("keeps the sync notice visible on the private changelog", () => {
    state.route = { changelog: true };
    const html = renderToStaticMarkup(<App />);
    expect(html).toContain("Changelog");
    expect(html).toContain("Sync notice");
  });

  it("does not show the private sync notice on public shares", () => {
    state.route = { shareToken: "token" };
    const html = renderToStaticMarkup(<App />);
    expect(html).toContain("Shared project");
    expect(html).not.toContain("Sync notice");
  });

  it("loads the novel view on its own when a novel opens", async () => {
    state.route = { projectId: "p1" };
    expect(renderToStaticMarkup(<App />)).toContain("Opening…");
    const html = await fullRender();
    expect(html).toContain("Project");
    expect(html).toContain("Sync notice");
  });

  it("explains instead of going blank when the novel view can't load", () => {
    // Error boundaries only run in the browser, so check the fallback itself.
    const boundary = new OpenFailed({ children: "Project" });
    boundary.state = OpenFailed.getDerivedStateFromError(new Error("Failed to fetch dynamically imported module"));
    const html = renderToStaticMarkup(<>{boundary.render()}</>);
    expect(html).toContain("This novel didn&#x27;t open.");
    expect(html).toContain("Failed to fetch dynamically imported module");
    expect(html).toContain("Try again");
  });
});

// Renders to completion, waiting for lazy components.
async function fullRender(): Promise<string> {
  const { prelude } = await prerenderToNodeStream(<App />);
  let html = "";
  for await (const chunk of prelude) html += chunk;
  return html;
}

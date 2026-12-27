import { renderToStaticMarkup } from "react-dom/server";
import { prerenderToNodeStream } from "react-dom/static";
import { describe, expect, it, vi } from "vitest";
import { DeferredBoundary, deferredView, retryable, retryFailedLoads } from "./deferred";

const Hello = ({ name }: { name: string }) => <p>Hello {name}</p>;
const module = { Hello };

async function fullRender(node: React.ReactNode): Promise<string> {
  const { prelude } = await prerenderToNodeStream(node);
  let html = "";
  for await (const chunk of prelude) html += chunk;
  return html;
}

describe("retryable loader", () => {
  it("imports once and shares the load in progress", async () => {
    const importer = vi.fn(async () => module);
    const loader = retryable(importer);
    expect(loader.loaded()).toBeUndefined();
    const [a, b] = await Promise.all([loader.load(), loader.load()]);
    expect(a).toBe(module);
    expect(b).toBe(module);
    await loader.load();
    expect(importer).toHaveBeenCalledTimes(1);
    expect(loader.loaded()).toBe(module);
  });

  it("keeps a failure until asked to try again, then imports again", async () => {
    const importer = vi.fn().mockRejectedValueOnce(new TypeError("Failed to fetch dynamically imported module")).mockResolvedValue(module);
    const loader = retryable(importer);
    const failed = loader.load();
    await expect(failed).rejects.toThrow("Failed to fetch");
    // Rendering the failed view again must not start another import.
    expect(loader.load()).toBe(failed);
    expect(importer).toHaveBeenCalledTimes(1);
    expect(loader.loaded()).toBeUndefined();
    await expect(loader.reload()).resolves.toBe(module);
    expect(importer).toHaveBeenCalledTimes(2);
  });

  it("tries every failed load again on retry, and leaves loaded ones be", async () => {
    const failing = vi.fn().mockRejectedValueOnce(new TypeError("offline")).mockResolvedValue(module);
    const fine = vi.fn(async () => module);
    const a = retryable(failing);
    const b = retryable(fine);
    await expect(a.load()).rejects.toThrow();
    await b.load();
    retryFailedLoads();
    await expect(a.load()).resolves.toBe(module);
    await b.reload();
    expect(failing).toHaveBeenCalledTimes(2);
    expect(fine).toHaveBeenCalledTimes(1);
  });
});

describe("deferred view", () => {
  it("shows the loading message, then the view with its props", async () => {
    const loader = retryable(async () => module);
    const View = deferredView(loader, (m) => m.Hello);
    const tree = (
      <DeferredBoundary name="Timeline" loading="Opening Timeline…" leave="Back">
        <View name="Ada" />
      </DeferredBoundary>
    );
    expect(renderToStaticMarkup(tree)).toContain("Opening Timeline…");
    expect(await fullRender(tree)).toContain("Hello <!-- -->Ada");
    // Once loaded it renders at once, without suspending again.
    expect(renderToStaticMarkup(tree)).toContain("<p>Hello Ada</p>");
  });

  it("offers a retry and a way out when the code doesn't load", () => {
    // Error boundaries only run in the browser, so check the fallback itself.
    const leave = <button>Back to Write</button>;
    const boundary = new DeferredBoundary({ name: "Submissions", loading: "Opening Submissions…", leave, children: "view" });
    boundary.state = DeferredBoundary.getDerivedStateFromError(new TypeError("Failed to fetch dynamically imported module"));
    const html = renderToStaticMarkup(<>{boundary.render()}</>);
    expect(html).toContain('role="alert"');
    expect(html).toContain("Submissions didn&#x27;t open.");
    expect(html).toContain("Check your connection, then try again.");
    expect(html).toContain("Try again");
    expect(html).toContain("Back to Write");
  });

  it("offers a reload instead when Lantern has been updated", () => {
    const boundary = new DeferredBoundary({ name: "Timeline", loading: "Opening Timeline…", leave: <button>Back to Write</button>, children: "view" });
    boundary.state = { error: new TypeError("Failed to fetch dynamically imported module"), updated: true };
    const html = renderToStaticMarkup(<>{boundary.render()}</>);
    expect(html).toContain("Lantern has been updated since you opened this page.");
    expect(html).toContain("Reload</button>");
    expect(html).toContain("Back to Write");
    expect(html).not.toContain("Check your connection");
    expect(html).not.toContain("Try again");
  });

  it("retries by clearing the error, so the view loads again", () => {
    const boundary = new DeferredBoundary({ name: "Analytics", loading: "Opening Analytics…", leave: null, children: "view" });
    boundary.state = { error: new Error("failed") };
    boundary.setState = (next) => Object.assign(boundary.state, next);
    boundary.retry();
    expect(boundary.state.error).toBeUndefined();
    expect(renderToStaticMarkup(<>{boundary.render()}</>)).toContain("view");
  });
});

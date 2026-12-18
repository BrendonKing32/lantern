import { describe, expect, it, vi } from "vitest";
import { warmDeferredViews } from "./warm";

/** A fake EventTarget that records listeners and fires them on demand. */
function events() {
  const listeners = new Map<string, (() => void)[]>();
  return {
    addEventListener: (type: string, fn: () => void) => listeners.set(type, [...(listeners.get(type) ?? []), fn]),
    fire(type: string) {
      const fns = listeners.get(type) ?? [];
      listeners.delete(type);
      fns.forEach((fn) => fn());
    },
    waiting: (type: string) => (listeners.get(type) ?? []).length,
  };
}

const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
};
const ok = (_url?: string) => Promise.resolve(new Response(""));

describe("warming the deferred views", () => {
  it("loads every view and re-requests the page's built files once the page is controlled", async () => {
    const sw = { ...events(), controller: {} };
    const loads = [vi.fn(async () => ({})), vi.fn(async () => ({}))];
    const fetch = vi.fn(ok);
    await expect(
      warmDeferredViews({ loads, serviceWorker: sw, connection: events(), fetch, loadedAssets: () => ["/assets/a.js", "/assets/a.js", "/assets/b.css"] }),
    ).resolves.toBe(true);
    loads.forEach((load) => expect(load).toHaveBeenCalledTimes(1));
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(["/assets/a.js", "/assets/b.css"]);
  });

  it("waits for a first-installed service worker to take control", async () => {
    const sw = { ...events(), controller: null };
    const load = vi.fn(async () => ({}));
    const done = warmDeferredViews({ loads: [load], serviceWorker: sw, connection: events() });
    await settle();
    expect(load).not.toHaveBeenCalled();
    sw.fire("controllerchange");
    await expect(done).resolves.toBe(true);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("waits until the page is idle", async () => {
    let idle!: () => void;
    const load = vi.fn(async () => ({}));
    const done = warmDeferredViews({ loads: [load], serviceWorker: { ...events(), controller: {} }, connection: events(), idle: () => new Promise((r) => (idle = r)) });
    await settle();
    expect(load).not.toHaveBeenCalled();
    idle();
    await expect(done).resolves.toBe(true);
  });

  it("tries again only when the connection returns, and stops after the last attempt", async () => {
    const connection = events();
    const load = vi.fn().mockRejectedValue(new TypeError("Failed to fetch dynamically imported module"));
    const done = warmDeferredViews({ loads: [load], serviceWorker: { ...events(), controller: {} }, connection, attempts: 2 });
    await settle();
    expect(load).toHaveBeenCalledTimes(1);
    // No timed retry loop: nothing happens until the browser says it's back online.
    await new Promise((r) => setTimeout(r, 20));
    expect(load).toHaveBeenCalledTimes(1);
    expect(connection.waiting("online")).toBe(1);
    connection.fire("online");
    await expect(done).resolves.toBe(false);
    expect(load).toHaveBeenCalledTimes(2);
    expect(connection.waiting("online")).toBe(0);
  });

  it("finishes on a retry once the connection is back", async () => {
    const connection = events();
    const load = vi.fn().mockRejectedValueOnce(new TypeError("offline")).mockResolvedValue({});
    const fetch = vi.fn().mockRejectedValueOnce(new TypeError("offline")).mockImplementation(ok);
    const done = warmDeferredViews({ loads: [load], serviceWorker: { ...events(), controller: {} }, connection, fetch, loadedAssets: () => ["/assets/a.js"] });
    await settle();
    connection.fire("online");
    await expect(done).resolves.toBe(true);
    expect(load).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("doesn't treat an HTTP error as a lost connection", async () => {
    const connection = events();
    const fetch = vi.fn(async () => new Response("", { status: 404 }));
    await expect(
      warmDeferredViews({ loads: [], serviceWorker: { ...events(), controller: {} }, connection, fetch, loadedAssets: () => ["/assets/gone.js"] }),
    ).resolves.toBe(true);
    expect(connection.waiting("online")).toBe(0);
  });
});

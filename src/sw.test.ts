import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Runs the real public/sw.js against a fake service worker global and records
// which requests it takes over.

const source = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");

type Listener = (event: unknown) => void;
type FakeResponse = { ok: boolean; type: string; clone: () => FakeResponse; text: () => Promise<string> };

function load(cacheNames = ["lantern-shell-v1", "lantern-assets-v1"]) {
  const listeners: Record<string, Listener> = {};
  const saved: { cache: string; key: string; body: string }[] = [];
  const deleted: string[] = [];
  const self = {
    location: { origin: "https://lantern.test" },
    addEventListener: (type: string, fn: Listener) => (listeners[type] = fn),
    skipWaiting() {},
    clients: { claim: async () => {} },
  };
  const caches = {
    open: async (cache: string) => ({
      add: async () => {},
      match: async () => undefined,
      put: async (key: string | { url: string }, res: FakeResponse) =>
        saved.push({ cache, key: typeof key === "string" ? key : key.url, body: await res.text() }),
    }),
    keys: async () => cacheNames,
    delete: async (name: string) => deleted.push(name),
    match: async () => undefined,
  };
  const fetch = async (req: { url: string }): Promise<FakeResponse> => {
    const body = `page for ${new URL(req.url).pathname}`;
    const res: FakeResponse = { ok: true, type: "basic", clone: () => res, text: async () => body };
    return res;
  };
  new Function("self", "caches", "fetch", source)(self, caches, fetch);

  async function navigate(path: string, method = "GET") {
    const request = { url: `https://lantern.test${path}`, method, mode: "navigate" };
    let responded: Promise<FakeResponse> | undefined;
    listeners.fetch({ request, respondWith: (r: Promise<FakeResponse>) => (responded = r) });
    if (responded) await responded;
    await new Promise((r) => setTimeout(r, 0));
    return responded !== undefined;
  }
  /** Whether the worker takes over a plain (non-navigation) request. */
  function takes(url: string) {
    let taken = false;
    listeners.fetch({ request: { url, method: "GET", mode: "cors" }, respondWith: () => (taken = true) });
    return taken;
  }
  return { listeners, saved, deleted, navigate, takes };
}

describe("service worker", () => {
  it("leaves the connector's sign-in pages to the browser", async () => {
    const sw = load();
    for (const path of ["/authorize?client_id=x", "/mcp", "/oauth/token", "/.well-known/oauth-authorization-server", "/api/projects", "/cdn-cgi/access/authorized"]) {
      expect(await sw.navigate(path), path).toBe(false);
    }
    expect(sw.saved).toEqual([]);
  });

  it("still serves app pages and keeps them as the offline shell", async () => {
    const sw = load();
    expect(await sw.navigate("/")).toBe(true);
    expect(await sw.navigate("/projects/abc")).toBe(true);
    expect(sw.saved.map((s) => [s.cache, s.key])).toEqual([
      ["lantern-shell-v2", "/"],
      ["lantern-shell-v2", "/"],
    ]);
  });

  it("ignores form posts", async () => {
    expect(await load().navigate("/authorize", "POST")).toBe(false);
  });

  it("drops the old shell, which may hold a saved consent page", async () => {
    const sw = load();
    let done: Promise<unknown> | undefined;
    sw.listeners.activate({ waitUntil: (p: Promise<unknown>) => (done = p) });
    await done;
    expect(sw.deleted).toEqual(["lantern-shell-v1"]);
  });

  it("drops the old Google Fonts cache and leaves other sites alone, now the fonts ship with the app", async () => {
    const sw = load(["lantern-shell-v2", "lantern-assets-v1", "lantern-fonts-v1"]);
    let done: Promise<unknown> | undefined;
    sw.listeners.activate({ waitUntil: (p: Promise<unknown>) => (done = p) });
    await done;
    expect(sw.deleted).toEqual(["lantern-fonts-v1"]);
    expect(sw.takes("https://fonts.gstatic.com/s/literata/v1/a.woff2")).toBe(false);
    expect(sw.takes("https://lantern.test/assets/literata-latin-opsz-normal-abc123.woff2")).toBe(true);
  });
});

// A fuller fake of the Cache Storage API, for pruning: real per-cache contents.
function loadBuild(build: string[] | null, stored: Record<string, Record<string, Response>> = {}) {
  const listeners: Record<string, Listener> = {};
  const stores = new Map<string, Map<string, Response>>(
    Object.entries(stored).map(([name, entries]) => [name, new Map(Object.entries(entries))]),
  );
  const store = (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map());
    return stores.get(name)!;
  };
  const key = (req: string | { url: string }) => new URL(typeof req === "string" ? req : req.url, "https://lantern.test").href;
  const caches = {
    open: async (name: string) => {
      const s = store(name);
      return {
        add: async () => {},
        match: async (req: string | { url: string }) => s.get(key(req))?.clone(),
        put: async (req: string | { url: string }, res: Response) => void s.set(key(req), res),
        delete: async (req: string | { url: string }) => s.delete(key(req)),
        keys: async () => [...s.keys()].map((url) => ({ url })),
      };
    },
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name),
    match: async () => undefined,
  };
  const self = {
    location: { origin: "https://lantern.test" },
    addEventListener: (type: string, fn: Listener) => (listeners[type] = fn),
    skipWaiting() {},
    clients: { claim: async () => {} },
  };
  const code = build ? source.replace("const BUILD_ASSETS = null;", `const BUILD_ASSETS = ${JSON.stringify(build)};`) : source;
  new Function("self", "caches", "fetch", code)(self, caches, async () => new Response(""));

  async function activate() {
    let done: Promise<unknown> | undefined;
    listeners.activate({ waitUntil: (p: Promise<unknown>) => (done = p) });
    await done;
  }
  const kept = () => [...store("lantern-assets-v1").keys()].map((url) => new URL(url).pathname).sort();
  return { activate, kept, stores };
}

const files = (...paths: string[]) => Object.fromEntries(paths.map((p) => [`https://lantern.test${p}`, new Response(p)]));

describe("service worker: old built files", () => {
  it("keeps every saved file when it wasn't built with a file list", async () => {
    const sw = loadBuild(null, { "lantern-assets-v1": files("/assets/a-1.js", "/assets/b-1.js") });
    await sw.activate();
    expect(sw.kept()).toEqual(["/assets/a-1.js", "/assets/b-1.js"]);
  });

  it("keeps this deploy's files and the last deploy's, and deletes older ones", async () => {
    const assets = files("/assets/a-1.js", "/assets/a-2.js", "/assets/a-3.js", "/assets/react-r.js", "/assets/icon.svg");

    // The first deploy with a list doesn't know which files the last one had, so it keeps only its own.
    const first = loadBuild(["/assets/a-2.js", "/assets/react-r.js"], { "lantern-assets-v1": assets });
    await first.activate();
    expect(first.kept()).toEqual(["/assets/a-2.js", "/assets/react-r.js"]);

    // The next deploy keeps the one before it, for pages still open from it.
    const stores = Object.fromEntries([...first.stores].map(([name, entries]) => [name, Object.fromEntries(entries)]));
    stores["lantern-assets-v1"] = { ...stores["lantern-assets-v1"], ...files("/assets/a-3.js") };
    const second = loadBuild(["/assets/a-3.js", "/assets/react-r.js"], stores);
    await second.activate();
    expect(second.kept()).toEqual(["/assets/a-2.js", "/assets/a-3.js", "/assets/react-r.js"]);

    // A third forgets the first.
    const after = Object.fromEntries([...second.stores].map(([name, entries]) => [name, Object.fromEntries(entries)]));
    const third = loadBuild(["/assets/a-4.js", "/assets/react-r.js"], after);
    await third.activate();
    expect(third.kept()).toEqual(["/assets/a-3.js", "/assets/react-r.js"]);
  });

  it("doesn't count the same deploy twice when it activates again", async () => {
    const build = ["/assets/a-2.js"];
    const sw = loadBuild(build, {
      "lantern-shell-v2": { "https://lantern.test/.lantern-builds": new Response(JSON.stringify([["/assets/a-1.js"], build])) },
      "lantern-assets-v1": files("/assets/a-0.js", "/assets/a-1.js", "/assets/a-2.js"),
    });
    await sw.activate();
    expect(sw.kept()).toEqual(["/assets/a-1.js", "/assets/a-2.js"]);
  });

  it("ignores a query string when matching a saved file to the list", async () => {
    const sw = loadBuild(["/assets/harper-h.wasm"], { "lantern-assets-v1": files("/assets/harper-h.wasm?v=1", "/assets/old-o.wasm") });
    await sw.activate();
    expect(sw.kept()).toEqual(["/assets/harper-h.wasm"]);
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import { appUpdated } from "./appUpdated";

const page = (entry: string) => `<!doctype html><head><script type="module" crossorigin src="${entry}"></script></head>`;
const serve = (body: string, status = 200) => vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status })));

afterEach(() => vi.unstubAllGlobals());

describe("appUpdated", () => {
  it("is true when the server's app page names another build", async () => {
    serve(page("/assets/index-NEW.js"));
    expect(await appUpdated("/assets/index-OLD.js")).toBe(true);
    expect(fetch).toHaveBeenCalledWith("/", { cache: "no-store" });
  });

  it("is false when this page is the current build", async () => {
    serve(page("/assets/index-NOW.js"));
    expect(await appUpdated("/assets/index-NOW.js")).toBe(false);
  });

  it("is false when it can't tell: offline, an error, or a sign-in page", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    expect(await appUpdated("/assets/index-OLD.js")).toBe(false);
    serve(page("/assets/index-NEW.js"), 503);
    expect(await appUpdated("/assets/index-OLD.js")).toBe(false);
    serve("<!doctype html><h1>Sign in</h1>");
    expect(await appUpdated("/assets/index-OLD.js")).toBe(false);
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "./api";

afterEach(() => vi.unstubAllGlobals());

describe("selected publication cover", () => {
  it.each([
    { type: "image/png", bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
    { type: "image/jpeg", bytes: [0xff, 0xd8, 0xff, 0x00] },
  ])("loads only the chosen image with credentials (%#)", async ({ type, bytes }) => {
    const fetch = vi.fn().mockResolvedValue(new Response(new Uint8Array(bytes), { headers: { "content-type": type } }));
    vi.stubGlobal("fetch", fetch);
    expect(await api.publicationCover("chosen")).toEqual({ type, bytes: new Uint8Array(bytes) });
    expect(fetch).toHaveBeenCalledExactlyOnceWith("/api/attachments/chosen", { credentials: "same-origin" });
  });

  it("refuses missing images, redirected sign-in pages and wrong-type bytes", async () => {
    for (const response of [
      new Response('{"error":"Cover not found"}', { status: 404 }),
      new Response("<html>Sign in</html>", { headers: { "content-type": "text/html" } }),
      new Response("not an image", { headers: { "content-type": "image/png" } }),
    ]) {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
      await expect(api.publicationCover("chosen")).rejects.toThrow();
    }
  });
});

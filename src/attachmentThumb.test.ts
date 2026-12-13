import { afterEach, describe, expect, it, vi } from "vitest";
import { makeThumbnail } from "./attachmentThumb";

function setup(width: number, height: number, types: (string | null)[] = ["image/webp"]) {
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({ drawImage: vi.fn() }),
    toBlob: vi.fn((done: (b: Blob | null) => void, type: string) => {
      const next = types.shift();
      done(next === null ? null : new Blob(["x"], { type: next ?? type }));
    }),
  };
  vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width, height, close: vi.fn() })));
  vi.stubGlobal("document", { createElement: () => canvas });
  return canvas;
}
const file = new File(["data"], "map.jpg", { type: "image/jpeg" });
afterEach(() => vi.unstubAllGlobals());

describe("makeThumbnail", () => {
  it("scales the long side to 480 px and keeps the original's size", async () => {
    const canvas = setup(4000, 3000);
    const made = await makeThumbnail(file);
    expect([canvas.width, canvas.height]).toEqual([480, 360]);
    expect(made).toMatchObject({ width: 4000, height: 3000 });
    expect(made?.thumb.type).toBe("image/webp");
    expect(canvas.toBlob).toHaveBeenCalledWith(expect.any(Function), "image/webp", 0.8);
  });

  it("doesn't upscale small images", async () => {
    const canvas = setup(200, 600);
    await makeThumbnail(file);
    expect([canvas.width, canvas.height]).toEqual([160, 480]);
    const small = setup(120, 80);
    await makeThumbnail(file);
    expect([small.width, small.height]).toEqual([120, 80]);
  });

  it("falls back to JPEG when the browser can't make WebP", async () => {
    const canvas = setup(1000, 1000, ["image/png", "image/jpeg"]);
    const made = await makeThumbnail(file);
    expect(made?.thumb.type).toBe("image/jpeg");
    expect(canvas.toBlob).toHaveBeenLastCalledWith(expect.any(Function), "image/jpeg", 0.82);
  });

  it("returns null for a file the browser can't decode", async () => {
    vi.stubGlobal("createImageBitmap", vi.fn(async () => { throw new Error("undecodable"); }));
    expect(await makeThumbnail(file)).toBeNull();
  });
});

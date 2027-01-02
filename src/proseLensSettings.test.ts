import { afterEach, expect, it, vi } from "vitest";
import { rememberedLens, rememberLens } from "./proseLensSettings";

afterEach(() => vi.unstubAllGlobals());

it("opens with no lens when the one remembered isn't one this page knows, as an older page meets My words", () => {
  let kept: string | null = null;
  vi.stubGlobal("sessionStorage", { getItem: () => kept, setItem: (_: string, id: string) => { kept = id; }, removeItem: () => { kept = null; } });
  rememberLens("own");
  expect(kept).toBe("own");
  expect(rememberedLens()).toBe("own");
  kept = "a later lens";
  expect(rememberedLens()).toBeNull();
});

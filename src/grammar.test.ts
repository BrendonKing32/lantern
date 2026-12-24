import { describe, expect, it, vi } from "vitest";
import { preloadGrammar, sparingData, stillTyping } from "./grammar";

const at = (head: number) => ({ empty: true, head });

describe("stillTyping", () => {
  const word = { from: 3, to: 10 };

  it("holds back a word that ends at the caret", () => {
    expect(stillTyping(word, at(10), true)).toBe(true);
  });

  it("marks the word once the caret is past it, inside it or before it", () => {
    for (const head of [11, 6, 3, 0]) expect(stillTyping(word, at(head), true)).toBe(false);
  });

  it("marks the word when the writer has selected text or left the editor", () => {
    expect(stillTyping(word, { empty: false, head: 10 }, true)).toBe(false);
    expect(stillTyping(word, at(10), false)).toBe(false);
  });
});

describe("sparingData", () => {
  it("spares Save-Data, mobile data and very slow connections", () => {
    expect(sparingData({ saveData: true })).toBe(true);
    expect(sparingData({ type: "cellular" })).toBe(true);
    expect(sparingData({ effectiveType: "2g" })).toBe(true);
    expect(sparingData({ effectiveType: "slow-2g" })).toBe(true);
  });

  it("doesn't spare an ordinary connection, or one the browser says nothing about", () => {
    expect(sparingData({ saveData: false, type: "wifi", effectiveType: "4g" })).toBe(false);
    expect(sparingData(undefined)).toBe(false);
  });
});

describe("preloadGrammar", () => {
  function setup(on = true, connection: { saveData?: boolean; type?: string } = {}) {
    let idle!: () => void;
    const state = { on };
    const load = vi.fn(() => Promise.resolve());
    const cancel = preloadGrammar({
      enabled: () => state.on,
      connection,
      idle: () => new Promise<void>((resolve) => (idle = resolve)),
      load,
    });
    const settle = async () => {
      idle?.();
      await new Promise((r) => setTimeout(r, 0));
    };
    return { state, load, cancel, settle };
  }

  it("starts the checker once the browser is idle", async () => {
    const { load, settle } = setup();
    expect(load).not.toHaveBeenCalled();
    await settle();
    expect(load).toHaveBeenCalledOnce();
  });

  it("never downloads it for a writer with grammar checking off", async () => {
    const { load, settle } = setup(false);
    await settle();
    expect(load).not.toHaveBeenCalled();
  });

  it("leaves it for the first check on a connection to spare", async () => {
    for (const connection of [{ saveData: true }, { type: "cellular" }]) {
      const { load, settle } = setup(true, connection);
      await settle();
      expect(load).not.toHaveBeenCalled();
    }
  });

  it("doesn't download it when checking is turned off, or the novel closed, before the browser is idle", async () => {
    const off = setup();
    off.state.on = false;
    await off.settle();
    expect(off.load).not.toHaveBeenCalled();

    const closed = setup();
    closed.cancel();
    await closed.settle();
    expect(closed.load).not.toHaveBeenCalled();
  });

  it("keeps a failed download quiet; the first check tries again", async () => {
    let idle!: () => void;
    const load = vi.fn(() => Promise.reject(new Error("offline")));
    preloadGrammar({ enabled: () => true, connection: {}, idle: () => new Promise<void>((r) => (idle = r)), load });
    idle();
    await new Promise((r) => setTimeout(r, 0));
    expect(load).toHaveBeenCalledOnce();
  });
});

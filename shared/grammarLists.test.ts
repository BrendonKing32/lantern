import { describe, expect, it } from "vitest";
import { isDictionaryWord, isIgnoredHash } from "./grammarLists";

describe("grammar list entries", () => {
  it("accepts dictionary words of letters, apostrophes and hyphens", () => {
    for (const w of ["Eärendil", "dinnae", "y’all", "half-elf"]) expect(isDictionaryWord(w)).toBe(true);
    for (const w of ["", "two words", "R2D2", "x".repeat(65), 7]) expect(isDictionaryWord(w)).toBe(false);
  });

  it("accepts unsigned 64-bit hashes written plainly", () => {
    for (const h of ["0", "1991856004376031228", "18446744073709551615"]) expect(isIgnoredHash(h)).toBe(true);
    for (const h of ["18446744073709551616", "-1", "01", "1e5", "", 12]) expect(isIgnoredHash(h)).toBe(false);
  });
});

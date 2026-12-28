import { expect, it } from "vitest";
import { isCommon } from "./commonWords";

it("passes over common words, contractions and numbers, possessive or not", () => {
  for (const word of ["the", "her", "said", "twelve", "nobody's", "o'clock", "y'all", "didn't", "she'd", "they're", "12", "3rd"]) {
    expect(isCommon(word), word).toBe(true);
  }
  for (const word of ["eye", "breath", "breath's", "looked", "half-light", "constructor"]) expect(isCommon(word), word).toBe(false);
});

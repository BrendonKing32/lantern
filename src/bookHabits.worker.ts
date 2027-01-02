import { findHabits } from "./bookHabits";
import type { BookQuestion } from "./bookReading";
import { findSpellings } from "./spellings";

self.addEventListener("message", ({ data }: MessageEvent<BookQuestion>) => {
  self.postMessage("spellings" in data ? findSpellings(data.spellings) : findHabits(data));
});

import { findPhrases, type HabitsInput } from "./bookHabits";

self.addEventListener("message", ({ data }: MessageEvent<HabitsInput>) => {
  self.postMessage(findPhrases(data));
});

import { findHabits, type HabitsInput } from "./bookHabits";

self.addEventListener("message", ({ data }: MessageEvent<HabitsInput>) => {
  self.postMessage(findHabits(data));
});

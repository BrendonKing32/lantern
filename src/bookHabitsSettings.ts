/** Whether Habits leaves out what characters say. Kept on this device, apart from the prose lens's own setting. */
const KEY = "lantern:bookHabits:skipDialogue";

export function habitsSkipDialogue(): boolean {
  try {
    return localStorage.getItem(KEY) !== "false";
  } catch {
    return true;
  }
}

export function saveHabitsSkipDialogue(skip: boolean): void {
  try {
    localStorage.setItem(KEY, String(skip));
  } catch {
    // Not kept beyond this page.
  }
}

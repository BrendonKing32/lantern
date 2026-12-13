// The lock's rules, shared by the Worker (which enforces them) and the app.

export const MIN_PASSCODE = 4;
export const MAX_PASSCODE = 200;
/** Auto-lock choices in minutes; 0 means never. */
export const IDLE_CHOICES = [0, 5, 15, 30, 60] as const;

export const isIdleChoice = (n: unknown): n is number =>
  typeof n === "number" && (IDLE_CHOICES as readonly number[]).includes(n);

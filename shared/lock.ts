// The lock's rules, shared by the Worker (which enforces them) and the app.

export const MIN_PASSCODE = 4;
/** A PIN has only ten symbols to a place, so it needs more places than a passcode. */
export const MIN_PIN = 6;
export const MAX_PASSCODE = 200;
/** Auto-lock choices in minutes; 0 means never. */
export const IDLE_CHOICES = [0, 5, 15, 30, 60] as const;

export const isIdleChoice = (n: unknown): n is number =>
  typeof n === "number" && (IDLE_CHOICES as readonly number[]).includes(n);

/** A number PIN: digits only, typed on the lock screen's keypad. */
export const isPin = (s: string): boolean => /^[0-9]+$/.test(s);

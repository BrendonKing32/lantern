-- Whether the passcode is a number PIN, so every device's lock screen shows a keypad for it.
ALTER TABLE lock_settings ADD COLUMN pin INTEGER NOT NULL DEFAULT 0;

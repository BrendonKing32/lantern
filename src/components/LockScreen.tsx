import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { LockStatus } from "../../shared/types";
import { api, ApiError, describeError } from "../api";
import {
  applyStatus,
  endSessionLater,
  endSessionNow,
  IDLE_CHOICES,
  idleExpired,
  idleMinutes,
  isLocked,
  isPin,
  isLockShortcut,
  lockedByServer,
  lockEnabled,
  lockHere,
  lockState,
  markActive,
  MIN_PASSCODE,
  MIN_PIN,
  pinLock,
  requestLock,
  unlockedHere,
  unlockWith,
} from "../lock";
import { syncDrafts } from "../sync";
import { MAX_PASSCODE } from "../../shared/lock";
import { LanternMark } from "./LanternMark";

const ACTIVITY = ["pointerdown", "keydown", "wheel", "touchstart", "mousemove"] as const;
const ACTIVITY_WRITE_MS = 15_000;
/** How often use is reported to the Worker, which keeps its own idle clock. */
const ACTIVITY_PING_MS = 60_000;
const IDLE_CHECK_MS = 20_000;
/** Long enough for an open chapter to send its last save before the Worker locks. */
const LOCK_SERVER_DELAY_MS = 500;

export const RESET_COMMAND = `npx wrangler d1 execute lantern-db --remote --command "DELETE FROM lock_settings"`;
const OFFLINE_SETTINGS = "Lock settings need a connection. Reconnect and try again.";

/** Whether this device is locked; the app unloads everything else while it is. */
export function useLocked(): boolean {
  useSyncExternalStore(lockState.subscribe, lockState.version, lockState.version);
  return isLocked();
}

/** Ends this device's unlocked session on the Worker. Offline, the next status check does it. */
function endSession() {
  endSessionLater(() => api.lockNow(true), LOCK_SERVER_DELAY_MS);
}

/**
 * Holds the lock for the whole private app: the lock screen, the shortcut,
 * auto-lock after a spell without use, and **Lock settings**.
 */
export function LockGate() {
  const locked = useLocked();
  const [settings, setSettings] = useState<{ notice?: string } | null>(null);

  const lockNow = useCallback(() => {
    if (!lockHere()) {
      setSettings({ notice: "Set a passcode first. You'll type it to unlock Lantern." });
      return;
    }
    endSession();
  }, []);

  useEffect(() => {
    const onLock = () => lockNow();
    const onSettings = () => setSettings({});
    const onServerLocked = () => lockedByServer();
    const onKey = (e: KeyboardEvent) => {
      if (!isLockShortcut(e) || isLocked()) return;
      e.preventDefault();
      e.stopPropagation();
      lockNow();
    };
    window.addEventListener("lantern:lock", onLock);
    window.addEventListener("lantern:lock-settings", onSettings);
    window.addEventListener("lantern:locked", onServerLocked);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("lantern:lock", onLock);
      window.removeEventListener("lantern:lock-settings", onSettings);
      window.removeEventListener("lantern:locked", onServerLocked);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [lockNow]);

  // Ask the Worker how things stand: a passcode set on another device, a session
  // that timed out, or one this device locked while offline and must still end.
  useEffect(() => {
    const refresh = () => {
      const wasLocked = isLocked();
      api.lockStatus().then(
        (s) => {
          if (wasLocked && !s.enabled) {
            setSettings({ notice: "The passcode was cleared. Set a new one to keep using the lock." });
          }
          if (isLocked() && s.enabled && s.unlocked) endSessionNow(() => api.lockNow());
          applyStatus(s);
        },
        () => {},
      );
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    refresh();
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  // Auto-lock: use in any tab counts, and a tab that slept past the limit locks on waking.
  const minutes = idleMinutes();
  useEffect(() => {
    if (locked || !minutes || !lockEnabled()) return;
    if (idleExpired()) {
      lockNow();
      return;
    }
    markActive();
    let lastWrite = Date.now();
    let lastPing = 0;
    const onActivity = () => {
      const now = Date.now();
      if (now - lastWrite >= ACTIVITY_WRITE_MS) {
        lastWrite = now;
        markActive(now);
      }
      if (now - lastPing >= ACTIVITY_PING_MS && navigator.onLine) {
        lastPing = now;
        void api.lockActive().catch(() => {});
      }
    };
    const check = () => {
      if (idleExpired()) lockNow();
    };
    for (const type of ACTIVITY) window.addEventListener(type, onActivity, { passive: true, capture: true });
    document.addEventListener("visibilitychange", check);
    const timer = window.setInterval(check, IDLE_CHECK_MS);
    return () => {
      for (const type of ACTIVITY) window.removeEventListener(type, onActivity, { capture: true });
      document.removeEventListener("visibilitychange", check);
      window.clearInterval(timer);
    };
  }, [locked, minutes, lockNow]);

  return (
    <>
      {locked && <LockScreen />}
      {settings && !locked && <LockSettingsDialog notice={settings.notice} onClose={() => setSettings(null)} />}
    </>
  );
}

function useOnline(): boolean {
  const [online, setOnline] = useState(() => typeof navigator === "undefined" || navigator.onLine);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  return online;
}

const KEYPAD = ["1", "2", "3", "4", "5", "6", "7", "8", "9"] as const;

/** The cover itself, a modal dialog over an app that's been unloaded. */
export function LockScreen() {
  const ref = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const online = useOnline();
  const pin = pinLock();
  const [passcode, setPasscodeText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [forgot, setForgot] = useState(false);

  // Before paint, so a reload while locked never shows anything else.
  useLayoutEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    document.documentElement.classList.add("is-locked");
    // A dialog opened later would sit above the lock, so the lock goes back on top.
    const onToggle = (e: Event) => {
      if (!d || e.target === d || !(e.target instanceof HTMLDialogElement) || !e.target.open) return;
      d.close();
      d.showModal();
    };
    window.addEventListener("toggle", onToggle, true);
    return () => {
      window.removeEventListener("toggle", onToggle, true);
      document.documentElement.classList.remove("is-locked");
    };
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !passcode) return;
    setBusy(true);
    setError(null);
    try {
      // A session end sent by locking must not land after the unlock, or it clears the new session.
      await unlockWith(async () => unlockedHere(await api.unlock(passcode)));
      // Writing saved on this device while locked goes to the server now.
      void syncDrafts();
    } catch (err) {
      setPasscodeText("");
      const wrongPin = pin && err instanceof ApiError && err.data?.code === "wrong_passcode";
      setError(wrongPin ? "That PIN isn't right. Try again." : describeError(err));
    } finally {
      setBusy(false);
    }
  };

  const press = (digit: string) => {
    setError(null);
    setPasscodeText((p) => (p.length < MAX_PASSCODE ? p + digit : p));
  };
  const erase = () => setPasscodeText((p) => p.slice(0, -1));

  // With a keypad button focused, number keys and Backspace still type the PIN, and Enter unlocks
  // rather than pressing that button again.
  const onPinKey = (e: ReactKeyboardEvent<HTMLFormElement>) => {
    if (e.target === inputRef.current || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === "Enter") {
      e.preventDefault();
      e.currentTarget.requestSubmit();
    } else if (/^[0-9]$/.test(e.key)) {
      e.preventDefault();
      press(e.key);
    } else if (e.key === "Backspace") {
      e.preventDefault();
      erase();
    }
  };

  return (
    <dialog
      ref={ref}
      className="lock-screen"
      aria-labelledby="lock-title"
      // Escape mustn't uncover the page; if the browser closes it anyway, it opens again.
      onCancel={(e) => e.preventDefault()}
      onClose={() => {
        const d = ref.current;
        if (d && !d.open && isLocked()) d.showModal();
      }}
    >
      <div className="lock-panel">
        <LanternMark />
        <h1 id="lock-title" className="lock-title">Lantern is locked</h1>
        {!online && (
          <p className="lock-note" role="status">
            Unlocking needs a connection. Reconnect to unlock.
          </p>
        )}
        {pin ? (
          <form className="lock-form lock-form-pin" onSubmit={(e) => void submit(e)} onKeyDown={onPinKey}>
            <label className="visually-hidden" htmlFor="lock-passcode">PIN</label>
            <input
              ref={inputRef}
              id="lock-passcode"
              type="password"
              // The keypad below types the PIN, so a phone keeps its own keyboard out of the way.
              inputMode="none"
              autoComplete="off"
              autoFocus
              placeholder="PIN"
              value={passcode}
              onChange={(e) => {
                setError(null);
                setPasscodeText(e.target.value.replace(/[^0-9]/g, "").slice(0, MAX_PASSCODE));
              }}
            />
            <div className="lock-keypad">
              {KEYPAD.map((d) => (
                <button key={d} type="button" className="lock-key" disabled={busy} onClick={() => press(d)}>
                  {d}
                </button>
              ))}
              <button type="button" className="lock-key lock-key-word" aria-label="Delete" disabled={busy || !passcode} onClick={erase}>
                ⌫
              </button>
              <button type="button" className="lock-key" disabled={busy} onClick={() => press("0")}>
                0
              </button>
              <button type="submit" className="lock-key lock-key-word lock-key-go" disabled={busy || !passcode || !online}>
                {busy ? "…" : "Unlock"}
              </button>
            </div>
          </form>
        ) : (
          <form className="lock-form" onSubmit={(e) => void submit(e)}>
            <label className="visually-hidden" htmlFor="lock-passcode">Passcode</label>
            <input
              id="lock-passcode"
              type="password"
              autoComplete="current-password"
              autoFocus
              placeholder="Passcode"
              value={passcode}
              onChange={(e) => setPasscodeText(e.target.value)}
            />
            <button type="submit" className="btn btn-lamp" disabled={busy || !passcode || !online}>
              {busy ? "Checking…" : "Unlock"}
            </button>
          </form>
        )}
        {error && <p className="lock-error" role="alert">{error}</p>}
        {forgot ? (
          <div className="lock-forgot">
            <p>Clear the passcode from your Cloudflare account, then reload this page. In your Lantern folder, run:</p>
            <pre className="lock-command"><code>{RESET_COMMAND}</code></pre>
            <p>
              Or open <b>lantern-db</b> under <b>D1</b> in the Cloudflare dashboard and run{" "}
              <code>DELETE FROM lock_settings</code> in its console.
            </p>
            <button type="button" className="btn" onClick={() => window.location.reload()}>
              Reload
            </button>
          </div>
        ) : (
          <div className="lock-links">
            <button type="button" className="btn btn-quiet" onClick={() => setForgot(true)}>
              {pin ? "Forgot your PIN?" : "Forgot your passcode?"}
            </button>
          </div>
        )}
      </div>
    </dialog>
  );
}

function settingsError(e: unknown): string {
  return e instanceof ApiError ? describeError(e) : OFFLINE_SETTINGS;
}

/** **Lock settings**: set, change or remove the passcode, and choose when Lantern locks itself. */
export function LockSettingsDialog({ notice, onClose }: { notice?: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [status, setStatus] = useState<LockStatus | null>(null);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [idle, setIdle] = useState(() => idleMinutes());
  const [pin, setPin] = useState(() => pinLock());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    let live = true;
    api.lockStatus().then(
      (s) => {
        if (!live) return;
        applyStatus(s);
        setStatus(s);
        setIdle(s.idle_minutes);
        if (s.enabled) setPin(s.pin);
      },
      (e) => live && setError(settingsError(e)),
    );
    return () => {
      live = false;
    };
  }, []);

  const existing = !!status?.enabled;
  const switching = existing && pin !== status?.pin;
  const changing = !existing || switching || next !== "" || again !== "";
  const noun = pin ? "PIN" : "passcode";
  const Noun = pin ? "PIN" : "Passcode";
  const currentNoun = status?.pin ? "PIN" : "passcode";

  const failed = (e: unknown) => {
    if (e instanceof ApiError && e.data?.code === "wrong_passcode") {
      setCurrent("");
      setError(`The current ${currentNoun} isn't right. Try again.`);
    } else {
      setError(settingsError(e));
    }
  };

  const save = async (andLock: boolean) => {
    if (!status) return;
    setError(null);
    if (changing) {
      if (switching && !next) return setError(pin ? "Type a new PIN to switch to a number PIN." : "Type a new passcode to switch from a number PIN.");
      if (pin && next && !isPin(next)) return setError("A PIN uses only the numbers 0 to 9.");
      if (next.length < (pin ? MIN_PIN : MIN_PASSCODE)) {
        return setError(pin ? `Use at least ${MIN_PIN} digits for the PIN.` : `Use at least ${MIN_PASSCODE} characters for the passcode.`);
      }
      if (next !== again) return setError(`The two ${noun}s don't match. Type the new one twice.`);
    }
    setBusy(true);
    try {
      applyStatus(await api.setLock({
        idle_minutes: idle,
        ...(changing ? { passcode: next, pin } : {}),
        ...(existing && changing ? { current } : {}),
      }));
      onClose();
      if (andLock) requestLock();
    } catch (e) {
      failed(e);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setError(null);
    setBusy(true);
    try {
      applyStatus(await api.clearLock(current));
      onClose();
    } catch (e) {
      failed(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog ref={ref} className="export lock-settings" onClose={onClose} aria-labelledby="lock-settings-title">
      <form
        method="dialog"
        onSubmit={(e) => {
          e.preventDefault();
          void save(!existing);
        }}
      >
        <h2 id="lock-settings-title">Lock settings</h2>
        {notice && <p className="export-note" role="status">{notice}</p>}
        <p className="export-note">
          Locking covers Lantern on this device, and Lantern refuses to open your writing there until you type the
          passcode. You stay signed in to Cloudflare Access. The passcode is the same on every device, and unlocking
          needs a connection. A number PIN unlocks with a keypad, quicker on a phone.
        </p>

        {!status && !error && <p className="export-note" role="status">Checking the lock…</p>}
        {status && (
          <>
            {existing && (
              <label className="export-author">
                Current {currentNoun} (to change or remove it)
                <input
                  type="password"
                  autoComplete="current-password"
                  inputMode={status.pin ? "numeric" : undefined}
                  autoFocus
                  value={current}
                  onChange={(e) => setCurrent(e.target.value)}
                />
              </label>
            )}
            <label className="export-author">
              Unlock with
              <select value={pin ? "pin" : "passcode"} onChange={(e) => setPin(e.target.value === "pin")}>
                <option value="passcode">A passcode</option>
                <option value="pin">A number PIN</option>
              </select>
            </label>
            <label className="export-author">
              {existing && !switching ? `New ${noun} (leave blank to keep it)` : existing ? `New ${noun}` : Noun}
              <input
                type="password"
                autoComplete="new-password"
                inputMode={pin ? "numeric" : undefined}
                autoFocus={!existing}
                value={next}
                onChange={(e) => setNext(e.target.value)}
              />
            </label>
            <label className="export-author">
              {existing ? `New ${noun} again` : `${Noun} again`}
              <input
                type="password"
                autoComplete="new-password"
                inputMode={pin ? "numeric" : undefined}
                value={again}
                onChange={(e) => setAgain(e.target.value)}
              />
            </label>
            <label className="export-author">
              Lock when Lantern isn't used for
              <select value={idle} onChange={(e) => setIdle(Number(e.target.value))}>
                {IDLE_CHOICES.map((m) => (
                  <option key={m} value={m}>
                    {m === 0 ? "Never (lock by hand)" : m === 60 ? "1 hour" : `${m} minutes`}
                  </option>
                ))}
              </select>
            </label>
          </>
        )}

        {error && <p className="export-error" role="alert">{error}</p>}

        <div className="export-actions">
          {existing && (
            <button type="button" className="btn btn-quiet lock-remove" disabled={busy} onClick={() => void remove()}>
              Remove {currentNoun}
            </button>
          )}
          <button type="button" className="btn btn-quiet" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-lamp" disabled={busy || !status}>
            {existing ? "Save" : "Save and lock"}
          </button>
        </div>
      </form>
    </dialog>
  );
}

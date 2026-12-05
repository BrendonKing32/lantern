import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { api } from "../api";
import {
  checkPasscode,
  clearPasscode,
  hasPasscode,
  IDLE_CHOICES,
  idleExpired,
  idleMinutes,
  isLocked,
  isLockShortcut,
  lock,
  lockState,
  markActive,
  MIN_PASSCODE,
  requestLock,
  requestReset,
  resetRequested,
  setIdleMinutes,
  setPasscode,
  unlock,
} from "../lock";
import { LanternMark } from "./LanternMark";

const ACTIVITY = ["pointerdown", "keydown", "wheel", "touchstart", "mousemove"] as const;
const ACTIVITY_WRITE_MS = 15_000;
const IDLE_CHECK_MS = 20_000;

function useLockVersion() {
  return useSyncExternalStore(lockState.subscribe, lockState.version, lockState.version);
}

/**
 * Holds the lock for the whole private app: the lock screen, the shortcut,
 * auto-lock after a spell without use, and **Lock settings**.
 */
export function LockGate() {
  useLockVersion();
  const locked = isLocked();
  const [settings, setSettings] = useState<{ notice?: string } | null>(null);
  const [resetState, setResetState] = useState<"checking" | "waiting" | null>(null);

  const lockNow = useCallback(() => {
    if (!lock()) setSettings({ notice: "Set a passcode first. You'll type it to unlock Lantern." });
  }, []);

  useEffect(() => {
    const onLock = () => lockNow();
    const onSettings = () => setSettings({});
    const onKey = (e: KeyboardEvent) => {
      if (!isLockShortcut(e) || isLocked()) return;
      e.preventDefault();
      e.stopPropagation();
      lockNow();
    };
    window.addEventListener("lantern:lock", onLock);
    window.addEventListener("lantern:lock-settings", onSettings);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("lantern:lock", onLock);
      window.removeEventListener("lantern:lock-settings", onSettings);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [lockNow]);

  // Auto-lock: use in any tab counts, and a tab that slept past the limit locks on waking.
  const minutes = idleMinutes();
  useEffect(() => {
    if (locked || !minutes || !hasPasscode()) return;
    if (idleExpired()) {
      lock();
      return;
    }
    markActive();
    let lastWrite = Date.now();
    const onActivity = () => {
      const now = Date.now();
      if (now - lastWrite < ACTIVITY_WRITE_MS) return;
      lastWrite = now;
      markActive(now);
    };
    const check = () => {
      if (idleExpired()) lock();
    };
    for (const type of ACTIVITY) window.addEventListener(type, onActivity, { passive: true, capture: true });
    document.addEventListener("visibilitychange", check);
    const timer = window.setInterval(check, IDLE_CHECK_MS);
    return () => {
      for (const type of ACTIVITY) window.removeEventListener(type, onActivity, { capture: true });
      document.removeEventListener("visibilitychange", check);
      window.clearInterval(timer);
    };
  }, [locked, minutes]);

  // A forgotten passcode is cleared once a request gets through Cloudflare Access
  // after signing out, which only happens after signing in again.
  const finishReset = useCallback(() => {
    if (!isLocked() || !resetRequested()) return;
    setResetState("checking");
    api.backupStatus().then(
      () => {
        clearPasscode();
        setResetState(null);
        setSettings({ notice: "You signed in again, so the old passcode is gone. Set a new one to keep using the lock." });
      },
      () => setResetState("waiting"),
    );
  }, []);
  useEffect(() => {
    finishReset();
    window.addEventListener("online", finishReset);
    return () => window.removeEventListener("online", finishReset);
  }, [finishReset]);

  return (
    <>
      {locked && <LockScreen resetState={resetRequested() ? resetState ?? "checking" : null} />}
      {settings && !locked && <LockSettingsDialog notice={settings.notice} onClose={() => setSettings(null)} />}
    </>
  );
}

/** The cover itself, a modal dialog so everything under it can't be seen, focused or typed into. */
export function LockScreen({ resetState }: { resetState: "checking" | "waiting" | null }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [passcode, setPasscodeText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Before paint, so a reload while locked never shows the page underneath.
  useLayoutEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    document.documentElement.classList.add("is-locked");
    // A dialog the page opens later would sit above the lock, so the lock goes back on top.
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
    const ok = await unlock(passcode);
    setBusy(false);
    if (!ok) {
      setPasscodeText("");
      setError("That passcode isn't right. Try again.");
    }
  };

  const forgot = () => {
    if (!navigator.onLine) {
      setError("Resetting the passcode needs a connection. Reconnect and try again.");
      return;
    }
    if (
      !confirm(
        "To reset the passcode, Lantern signs you out of Cloudflare Access. Sign in again and the old passcode is cleared. Anything you've written is kept.",
      )
    )
      return;
    requestReset();
    window.location.assign("/cdn-cgi/access/logout");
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
        {resetState ? (
          <p className="lock-note" role="status">
            {resetState === "checking"
              ? "Checking your sign-in…"
              : "Sign in to Cloudflare Access again to finish resetting your passcode."}
          </p>
        ) : null}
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
          <button type="submit" className="btn btn-lamp" disabled={busy || !passcode}>
            {busy ? "Checking…" : "Unlock"}
          </button>
        </form>
        {error && <p className="lock-error" role="alert">{error}</p>}
        <div className="lock-links">
          {resetState === "waiting" ? (
            <button type="button" className="btn btn-quiet" onClick={() => window.location.reload()}>
              Sign in
            </button>
          ) : (
            <button type="button" className="btn btn-quiet" onClick={forgot}>
              Forgot your passcode?
            </button>
          )}
        </div>
      </div>
    </dialog>
  );
}

/** **Lock settings**: set, change or remove the passcode, and choose when Lantern locks itself. */
export function LockSettingsDialog({ notice, onClose }: { notice?: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const existing = hasPasscode();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [idle, setIdle] = useState(() => idleMinutes());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);

  const changing = !existing || next !== "" || again !== "";

  const save = async (andLock: boolean) => {
    setError(null);
    if (changing) {
      if (next.length < MIN_PASSCODE) return setError(`Use at least ${MIN_PASSCODE} characters for the passcode.`);
      if (next !== again) return setError("The two passcodes don't match. Type the new one twice.");
    }
    setBusy(true);
    try {
      if (existing && changing && !(await checkPasscode(current))) {
        setCurrent("");
        return setError("The current passcode isn't right. Try again.");
      }
      if (changing && !(await setPasscode(next))) {
        return setError("This browser won't keep a passcode, so the lock can't be used here. Check that site data is allowed for Lantern.");
      }
      setIdleMinutes(idle);
      onClose();
      if (andLock) requestLock();
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setError(null);
    setBusy(true);
    try {
      if (!(await checkPasscode(current))) {
        setCurrent("");
        return setError("The current passcode isn't right. Try again.");
      }
      clearPasscode();
      onClose();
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
          The lock covers Lantern on this device until you type the passcode. You stay signed in, and it works
          offline. The passcode is kept only on this device.
        </p>

        {existing && (
          <label className="export-author">
            Current passcode (to change or remove it)
            <input type="password" autoComplete="current-password" autoFocus value={current} onChange={(e) => setCurrent(e.target.value)} />
          </label>
        )}
        <label className="export-author">
          {existing ? "New passcode (leave blank to keep it)" : "Passcode"}
          <input
            type="password"
            autoComplete="new-password"
            autoFocus={!existing}
            value={next}
            onChange={(e) => setNext(e.target.value)}
          />
        </label>
        <label className="export-author">
          {existing ? "New passcode again" : "Passcode again"}
          <input type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} />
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

        {error && <p className="export-error" role="alert">{error}</p>}

        <div className="export-actions">
          {existing && (
            <button type="button" className="btn btn-quiet lock-remove" disabled={busy} onClick={() => void remove()}>
              Remove passcode
            </button>
          )}
          <button type="button" className="btn btn-quiet" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-lamp" disabled={busy}>
            {existing ? "Save" : "Save and lock"}
          </button>
        </div>
      </form>
    </dialog>
  );
}

import type { SaveState } from "./ChapterEditor";

const STATUS_TEXT: Record<SaveState, string> = {
  loading: "Opening",
  saved: "Saved",
  editing: "Writing",
  saving: "Saving",
  offline: "Offline, kept on this device",
  conflict: "Choose a version",
  signedout: "Signed out, reload to sign in",
  error: "Not saved",
};

interface Save {
  state: SaveState;
  detail?: string;
}

interface Words {
  /** In the open chapter. */
  chapter: number;
  /** Written since the novel was opened. */
  session: number;
  /** Written today across all novels, and the daily goal (null: none). */
  today: { words: number; goal: number | null } | null;
}

/** Take the writer to the notice asking which version to keep. */
const showConflict = () => {
  const notice = document.querySelector<HTMLElement>(".page .conflict");
  notice?.querySelector<HTMLElement>(".conflict-actions button")?.focus({ preventScroll: true });
  notice?.scrollIntoView({ block: "center" });
};

interface FocusBarProps {
  save: Save;
  words: Words;
  /** The mouse moved a moment ago. */
  stirred: boolean;
  dimmingOn: boolean;
  onDimming: () => void;
  typewriterOn: boolean;
  onTypewriter: () => void;
  onPomodoro: () => void;
  onLeave: () => void;
}

/** The quiet bar at the foot of focus mode. */
export function FocusBar({
  save, words, stirred, dimmingOn, onDimming, typewriterOn, onTypewriter, onPomodoro, onLeave,
}: FocusBarProps) {
  // A save problem keeps the foot bar in view: focus mode must never hide that writing isn't safe.
  const saveTrouble = save.state === "error" || save.state === "conflict" || save.state === "offline" || save.state === "signedout";

  return (
    <footer className={`focus-bar${stirred || saveTrouble ? " is-shown" : ""}`} aria-label="Focus mode">
      <span className={`save-state save-${save.state}`} title={save.detail} aria-live="polite">
        {save.state === "error" && save.detail ? `Not saved: ${save.detail}` : STATUS_TEXT[save.state]}
      </span>
      <span className="focus-count">
        {words.chapter.toLocaleString()} words
        {words.session > 0 && <span className="session"> · +{words.session.toLocaleString()} this session</span>}
        {words.today?.goal && <> · {Math.max(0, words.today.words).toLocaleString()} / {words.today.goal.toLocaleString()} today</>}
      </span>
      <span className="desk-spacer" />
      <button className="btn btn-quiet" onClick={onPomodoro}>Pomodoro timer</button>
      <button
        className={`btn btn-quiet${dimmingOn ? " is-on" : ""}`}
        aria-pressed={dimmingOn}
        title="Dim every paragraph but the one you're writing"
        onClick={onDimming}
      >
        Dim
      </button>
      <button
        className={`btn btn-quiet${typewriterOn ? " is-on" : ""}`}
        aria-pressed={typewriterOn}
        title="Keep the line you're writing in the middle of the screen"
        onClick={onTypewriter}
      >
        Typewriter
      </button>
      <button className="btn btn-quiet" title="Leave focus mode (Esc)" onClick={onLeave}>
        Leave focus
      </button>
    </footer>
  );
}

interface DeskStatusProps {
  /** Whether Write is showing. */
  writing: boolean;
  phone: boolean;
  save: Save;
  /** `chapter` is null when no chapter is open. */
  words: Omit<Words, "chapter"> & { chapter: number | null; book: number };
}

/** The line at the foot of the desk: whether the writing is saved, and how much there is. */
export function DeskStatus({ writing, phone, save, words }: DeskStatusProps) {
  return (
    <footer className="desk-status" aria-live="polite">
      {/* Only the chapter editor reports here; other views show their own save state. */}
      {writing && words.chapter !== null && (phone && save.state === "conflict" ? (
        // The notice may be far up the page with the keyboard open: take the writer to it.
        <button type="button" className={`btn btn-quiet save-state save-${save.state}`} onClick={showConflict}>
          {STATUS_TEXT.conflict}
        </button>
      ) : (
        <span className={`save-state save-${save.state}`} title={save.detail}>
          {save.state === "error" && save.detail ? `Not saved: ${save.detail}` : STATUS_TEXT[save.state]}
        </span>
      ))}
      {!writing ? (
        <span>{words.book.toLocaleString()} words in the book</span>
      ) : (
        words.chapter !== null && <span>{words.chapter.toLocaleString()} words</span>
      )}
      {/* Today's goal when there is one, otherwise this session; the other is in the tooltip. */}
      {!phone && words.today?.goal ? (
        <span
          className={Math.max(0, words.today.words) >= words.today.goal ? "session" : undefined}
          title={words.session > 0 ? `+${words.session.toLocaleString()} this session` : undefined}
        >
          {Math.max(0, words.today.words).toLocaleString()} / {words.today.goal.toLocaleString()} today
        </span>
      ) : !phone && words.session > 0 && <span className="session">+{words.session.toLocaleString()} this session</span>}
    </footer>
  );
}

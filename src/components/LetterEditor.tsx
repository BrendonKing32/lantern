import { useEffect, useMemo, useRef, useState } from "react";
import CodeMirror, { EditorView } from "@uiw/react-codemirror";
import type { BibleEntry, Dialect, Letter, LetterKind, LetterWithContent } from "../../shared/types";
import { countWords } from "../../shared/wordcount";
import { ApiError, api, describeError } from "../api";
import { basicSetup, proseExtensions } from "../editorSetup";
import { grammar, grammarEnabled } from "../grammar";
import { cache } from "../local";
import { KIND_NAMES, clearDraft, copyLetter, draftsAvailable, lengthLine, readDraft, writeDraft } from "../letters";
import { HistoryPanel, type HistorySource } from "./HistoryPanel";
import { sentLabels } from "../submissionText";
import { requestMarkdownReference } from "../formatting";

/** How long after the writer pauses a letter is saved. */
const SAVE_DELAY = 1000;
export const NO_STORAGE = "This browser won't keep unsaved writing on this device, so the letter can't be edited here.";
const OFFLINE_CHANGES = "Changing letters needs a connection.";

interface Props {
  projectId: string;
  novelTitle: string;
  dialect: Dialect;
  offline: boolean;
  /** The letter to open first. */
  startAt?: string;
}

/** **Query and synopsis**: the novel's letters on the left, the selected one open on the right. */
export function LetterEditor({ projectId, novelTitle, dialect, offline, startAt }: Props) {
  const [letters, setLettersState] = useState<Letter[] | null>(null);
  const [selected, setSelected] = useState<string | null>(startAt ?? null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const setLetters = (update: (list: Letter[]) => Letter[]) =>
    setLettersState((list) => {
      const next = update(list ?? []);
      void cache.setLetters(projectId, next).catch(() => {});
      return next;
    });

  useEffect(() => {
    let live = true;
    api.letters(projectId).then(
      (list) => {
        if (!live) return;
        setLettersState(list);
        void cache.setLetters(projectId, list).catch(() => {});
      },
      async (err) => {
        const list = await cache.letters(projectId).catch(() => null);
        if (!live) return;
        if (list) setLettersState(list);
        else setError(describeError(err));
      },
    );
    return () => {
      live = false;
    };
  }, [projectId, offline]);

  useEffect(() => {
    if (letters && !letters.some((l) => l.id === selected)) setSelected(letters[0]?.id ?? null);
  }, [letters, selected]);

  const start = async (kind: LetterKind, name: string) => {
    setError(null);
    try {
      const letter = await api.createLetter(projectId, kind, name);
      setLetters((list) => [...list, letter]);
      setSelected(letter.id);
      setAdding(false);
    } catch (err) {
      setError(describeError(err));
    }
  };

  if (!letters) {
    return error ? (
      <div className="screen-message" role="alert">
        <p>The letters didn't load.</p>
        <p className="screen-message-detail">{error}</p>
      </div>
    ) : (
      <div className="screen-message">Opening letters…</div>
    );
  }

  const current = letters.find((l) => l.id === selected) ?? null;
  const hasKind = (kind: LetterKind) => letters.some((l) => l.kind === kind);

  return (
    <div className="letters">
      <nav className="letter-list" aria-label="Letters">
        <LetterList letters={letters} selected={selected} onSelect={setSelected} />
        <div className="letter-starts">
          {!hasKind("query") && (
            <button className="btn btn-quiet" disabled={offline} onClick={() => void start("query", "Query letter")}>
              Start a query letter
            </button>
          )}
          {!hasKind("synopsis") && (
            <button className="btn btn-quiet" disabled={offline} onClick={() => void start("synopsis", "Synopsis")}>
              Start a synopsis
            </button>
          )}
          {adding ? (
            <NewLetterForm onAdd={(kind, name) => void start(kind, name)} onCancel={() => setAdding(false)} />
          ) : (
            <button className="btn btn-quiet" disabled={offline} onClick={() => setAdding(true)}>
              New letter
            </button>
          )}
          {offline && <p className="submissions-note">{OFFLINE_CHANGES}</p>}
          {error && (
            <p className="submissions-note bible-error" role="alert">
              {error}
            </p>
          )}
        </div>
      </nav>
      <div className="letter-pane">
        {current ? (
          <LetterPane
            key={current.id}
            letter={current}
            projectId={projectId}
            novelTitle={novelTitle}
            dialect={dialect}
            offline={offline}
            onChanged={(l) => setLetters((list) => list.map((x) => (x.id === l.id ? { ...x, ...l } : x)))}
            onDeleted={() => setLetters((list) => list.filter((x) => x.id !== current.id))}
          />
        ) : (
          <p className="submissions-empty">
            Keep the query letter and synopsis for this novel here, with word counts and <strong>History</strong>, apart from the chapters.
          </p>
        )}
      </div>
    </div>
  );
}

export function LetterList({ letters, selected, onSelect }: { letters: Letter[]; selected: string | null; onSelect: (id: string) => void }) {
  return (
    <ul className="letter-items">
      {letters.map((l) => (
        <li key={l.id}>
          <button className={`bible-item${l.id === selected ? " is-selected" : ""}`} aria-current={l.id === selected ? "true" : undefined} onClick={() => onSelect(l.id)}>
            <span className="bible-item-name">{l.name}</span>
            <span className="bible-item-aka">
              {KIND_NAMES[l.kind]} · {l.word_count.toLocaleString("en-US")} {l.word_count === 1 ? "word" : "words"}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function NewLetterForm({ onAdd, onCancel }: { onAdd: (kind: LetterKind, name: string) => void; onCancel: () => void }) {
  const [kind, setKind] = useState<LetterKind>("other");
  const [name, setName] = useState("");
  return (
    <form
      className="letter-new"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) onAdd(kind, name.trim());
      }}
    >
      <select aria-label="Kind" value={kind} onChange={(e) => setKind(e.target.value as LetterKind)}>
        <option value="query">Query letter</option>
        <option value="synopsis">Synopsis</option>
        <option value="other">Other (a bio, a pitch)</option>
      </select>
      <input aria-label="Name" autoFocus maxLength={120} placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} />
      <button className="btn btn-lamp" disabled={!name.trim()}>
        Add
      </button>
      <button type="button" className="btn btn-quiet" onClick={onCancel}>
        Cancel
      </button>
    </form>
  );
}

type SaveState =
  | { state: "saved" | "saving" | "editing" | "offline" | "readonly" }
  | { state: "error"; detail: string }
  | { state: "conflict"; version: number; content: string };

export function saveLabel(s: SaveState): string {
  switch (s.state) {
    case "saved":
      return "Saved";
    case "saving":
      return "Saving";
    case "editing":
      return "Editing";
    case "offline":
      return "Not saved yet: offline";
    case "readonly":
      return NO_STORAGE;
    case "error":
      return `Not saved: ${s.detail}`;
    case "conflict":
      return "This letter changed on another device.";
  }
}

interface PaneProps {
  letter: Letter;
  projectId: string;
  novelTitle: string;
  dialect: Dialect;
  offline: boolean;
  onChanged: (letter: Partial<Letter> & { id: string }) => void;
  onDeleted: () => void;
}

function LetterPane({ letter, projectId, novelTitle, dialect, offline, onChanged, onDeleted }: PaneProps) {
  const [doc, setDoc] = useState<{ content: string; key: number } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [status, setStatus] = useState<SaveState>({ state: "saved" });
  const [words, setWords] = useState(letter.word_count);
  const [renaming, setRenaming] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [entries, setEntries] = useState<BibleEntry[]>([]);
  // "Sent to … on …" for History copies kept by submissions.
  const [sent, setSent] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    if (!historyOpen) return;
    api.submissions(projectId).then((list) => setSent(sentLabels(list)), () => {});
  }, [historyOpen, projectId]);
  const canKeepDrafts = useMemo(draftsAvailable, []);
  const text = useRef("");
  const base = useRef(letter.version);
  const timer = useRef<number | undefined>(undefined);
  const busy = useRef(false);
  const offlineRef = useRef(offline);
  offlineRef.current = offline;

  /** Send the waiting draft, if there is one. */
  const flush = async (snapshot?: "restore" | "conflict") => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    const draft = readDraft(letter.id);
    if (!draft || busy.current) return;
    if (offlineRef.current) return setStatus({ state: "offline" });
    busy.current = true;
    setStatus({ state: "saving" });
    try {
      const saved = await api.saveLetter(letter.id, draft.content, draft.base_version, snapshot);
      base.current = saved.version;
      onChanged(saved);
      void cache.setLetter({ ...saved, content: draft.content }).catch(() => {});
      const latest = readDraft(letter.id);
      if (latest && latest.content === draft.content) {
        clearDraft(letter.id);
        setStatus({ state: "saved" });
      } else if (latest) {
        // Typed more while saving: send that next, against the new version.
        writeDraft(letter.id, { ...latest, base_version: saved.version });
        timer.current = window.setTimeout(() => void flush(), SAVE_DELAY);
        setStatus({ state: "editing" });
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && typeof err.data?.content === "string") {
        setStatus({ state: "conflict", version: Number(err.data.version), content: err.data.content });
      } else if (!(err instanceof ApiError)) {
        setStatus({ state: "offline" });
      } else {
        setStatus({ state: "error", detail: describeError(err) });
      }
    } finally {
      busy.current = false;
    }
  };

  useEffect(() => {
    let live = true;
    const open = (loaded: LetterWithContent) => {
      if (!live) return;
      base.current = loaded.version;
      const draft = canKeepDrafts ? readDraft(letter.id) : null;
      const content = draft?.content ?? loaded.content;
      text.current = content;
      setWords(countWords(content));
      setDoc({ content, key: Date.now() });
      if (!canKeepDrafts) setStatus({ state: "readonly" });
      else if (draft) void flush();
    };
    api.letter(letter.id).then(
      (loaded) => {
        void cache.setLetter(loaded).catch(() => {});
        open(loaded);
      },
      async (err) => {
        const cached = await cache.letter(letter.id).catch(() => null);
        if (cached) open(cached);
        else if (live) setLoadError(describeError(err));
      },
    );
    void cache.bible(projectId).then((list) => live && list && setEntries(list), () => {});
    return () => {
      live = false;
      window.clearTimeout(timer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [letter.id]);

  // Send whatever waited while offline as soon as the connection is back.
  useEffect(() => {
    if (!offline && readDraft(letter.id)) void flush();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offline]);

  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const dialectRef = useRef(dialect);
  dialectRef.current = dialect;
  const extensions = useMemo(
    () => [
      ...proseExtensions,
      EditorView.contentAttributes.of({ "aria-label": "Letter text" }),
      ...(grammarEnabled()
        ? [grammar({ projectId: () => projectId, entries: () => entriesRef.current, dialect: () => dialectRef.current }), EditorView.contentAttributes.of({ spellcheck: "false" })]
        : [EditorView.contentAttributes.of({ spellcheck: "true" })]),
      ...(canKeepDrafts ? [] : [EditorView.editable.of(false)]),
    ],
    [projectId, canKeepDrafts],
  );

  const change = (value: string) => {
    if (!canKeepDrafts) return;
    text.current = value;
    setWords(countWords(value));
    try {
      // Every change is kept on this device at once, then saved after a pause.
      writeDraft(letter.id, { content: value, base_version: base.current, saved_at: Date.now() });
    } catch {
      setStatus({ state: "readonly" });
      return;
    }
    // While the writer chooses between versions, keep typing on this device but send nothing.
    if (status.state === "conflict") return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void flush(), SAVE_DELAY);
    setStatus(offlineRef.current ? { state: "offline" } : { state: "editing" });
  };

  const keepMine = () => {
    if (status.state !== "conflict") return;
    writeDraft(letter.id, { content: text.current, base_version: status.version, saved_at: Date.now() });
    void flush("conflict");
  };
  const useOther = () => {
    if (status.state !== "conflict") return;
    clearDraft(letter.id);
    base.current = status.version;
    text.current = status.content;
    setWords(countWords(status.content));
    setDoc({ content: status.content, key: Date.now() });
    setStatus({ state: "saved" });
  };

  const restore = (content: string) => {
    try {
      writeDraft(letter.id, { content, base_version: base.current, saved_at: Date.now() });
    } catch {
      return setStatus({ state: "readonly" });
    }
    text.current = content;
    setWords(countWords(content));
    setDoc({ content, key: Date.now() });
    setHistoryOpen(false);
    void flush("restore");
  };

  const rename = async (name: string) => {
    setRenaming(false);
    const n = name.trim();
    if (!n || n === letter.name) return;
    try {
      onChanged(await api.updateLetter(letter.id, { name: n }));
    } catch (err) {
      setNotice(describeError(err));
    }
  };

  const remove = async () => {
    if (!confirm(`Delete ${letter.name}? Its History is kept.`)) return;
    try {
      await api.deleteLetter(letter.id);
      clearDraft(letter.id);
      onDeleted();
    } catch (err) {
      setNotice(describeError(err));
    }
  };

  const exportWord = async () => {
    let author = "";
    try {
      author = localStorage.getItem("lantern:author") ?? "";
    } catch {
      /* no saved name */
    }
    const { exportLetter } = await import("../export");
    exportLetter(novelTitle, letter.name, author, text.current);
  };

  const history: HistorySource = {
    reasonLabel: (snap) => (snap.reason === "sent" ? sent.get(snap.id) ?? "Sent" : null),
    key: letter.id,
    list: () => api.letterHistory(letter.id),
    read: (snapshotId) => api.letterSnapshot(letter.id, snapshotId),
    noun: "letter",
    note: "Lantern keeps a copy at most every 10 minutes while you write, and always before a restore and when you keep this device's version over another.",
  };

  if (loadError) {
    return (
      <div className="screen-message" role="alert">
        <p>This letter didn't open.</p>
        <p className="screen-message-detail">{loadError}</p>
      </div>
    );
  }

  return (
    <article className="letter">
      <header className="letter-head">
        {renaming ? (
          <input
            className="letter-rename"
            defaultValue={letter.name}
            autoFocus
            maxLength={120}
            aria-label="Letter name"
            onBlur={(e) => void rename(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
              if (e.key === "Escape") setRenaming(false);
            }}
          />
        ) : (
          <h3 className="letter-name" title={offline ? undefined : "Double-click to rename"} onDoubleClick={() => !offline && setRenaming(true)}>
            {letter.name}
          </h3>
        )}
        <span className="desk-spacer" />
        <button className="btn btn-quiet" onClick={() => setHistoryOpen(true)}>
          History
        </button>
        <button className="btn btn-quiet" onClick={requestMarkdownReference}>
          Markdown shortcuts
        </button>
        <button
          className="btn btn-quiet"
          onClick={() => copyLetter(text.current).then(() => setNotice("Copied."), () => setNotice("The browser didn't allow copying."))}
        >
          Copy
        </button>
        {letter.kind !== "query" && (
          <button className="btn btn-quiet" onClick={() => void exportWord()}>
            Export
          </button>
        )}
        <details className="chapter-actions">
          <summary className="icon-btn" aria-label={`Actions for ${letter.name}`} title={`Actions for ${letter.name}`}>
            <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="3" cy="8" r=".75" /><circle cx="8" cy="8" r=".75" /><circle cx="13" cy="8" r=".75" /></svg>
          </summary>
          <div className="chapter-actions-menu">
            <button disabled={offline} onClick={() => setRenaming(true)}>Rename</button>
            <button disabled={offline} onClick={() => void remove()}>Delete…</button>
          </div>
        </details>
      </header>
      {notice && (
        <p className="submissions-note" role="status">
          {notice}
        </p>
      )}
      {status.state === "conflict" && (
        <div className="check-notice letter-conflict" role="alert">
          <p>This letter changed on another device. Which version should Lantern keep?</p>
          <button className="btn btn-lamp" onClick={keepMine}>
            Keep this device's version
          </button>
          <button className="btn btn-quiet" onClick={useOther}>
            Use the other version
          </button>
        </div>
      )}
      {doc === null ? (
        <p className="page-loading">Opening letter…</p>
      ) : (
        <CodeMirror
          key={doc.key}
          className="letter-editor"
          value={doc.content}
          onChange={change}
          extensions={extensions}
          basicSetup={basicSetup}
          theme="none"
          placeholder={letter.kind === "query" ? "Dear …" : "Begin here."}
        />
      )}
      <footer className="letter-foot">
        <span>{lengthLine(letter.kind, words)}</span>
        <span className={`entry-status${status.state === "error" || status.state === "readonly" ? " is-error" : ""}`} aria-live="polite">
          {saveLabel(status)}
        </span>
        {status.state === "error" && !offline && (
          <button className="btn btn-quiet" onClick={() => void flush()}>
            Try again
          </button>
        )}
      </footer>
      {historyOpen && (
        <HistoryPanel
          source={history}
          title={letter.name}
          currentText={() => text.current}
          canRestore={!offline && canKeepDrafts && status.state !== "conflict"}
          onRestore={restore}
          onClose={() => setHistoryOpen(false)}
        />
      )}
    </article>
  );
}

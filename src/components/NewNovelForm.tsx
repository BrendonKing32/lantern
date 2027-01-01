import { useRef, useState, type FormEvent } from "react";
import { api, ApiError, describeError } from "../api";
import { navigate } from "../router";
import { BUILT_IN_STARTERS, builtInOutline, outlineCounts, type BuiltInStarterId } from "../../shared/starters";

const NEEDS_CONNECTION = "Starting with an outline needs a connection. Reconnect to create this novel.";

interface Props {
  /** The title field's label. */
  label: string;
  disconnected: boolean;
  /** Open the import dialog; absent offline. */
  onImport?: () => void;
}

/** The shelf's form for a new novel: blank, or from an outline starter (docs/design/outline-starters.md). */
export function NewNovelForm({ label, disconnected, onImport }: Props) {
  const [title, setTitle] = useState("");
  const [starter, setStarter] = useState<BuiltInStarterId | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Kept while the same form is sent again, so a retry after a lost answer finds the same novel.
  const operationId = useRef<string | null>(null);
  const changed = () => {
    operationId.current = null;
    setError(null);
  };

  const outline = starter && builtInOutline(starter);
  const needsConnection = starter !== null && disconnected;

  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (creating || needsConnection) return;
    setCreating(true);
    setError(null);
    const name = title.trim() || "Untitled novel";
    try {
      if (starter) {
        operationId.current ??= crypto.randomUUID();
        const p = await api.createProject(name, { starter: { kind: "built-in", id: starter }, operationId: operationId.current });
        operationId.current = null;
        try {
          sessionStorage.setItem(`lantern:open-view:${p.id}`, "board");
        } catch {
          /* opens in Write instead */
        }
        navigate(p.id);
      } else {
        navigate((await api.createProject(name)).id);
      }
    } catch (err) {
      // The novel this made has since been deleted, so trying again makes another.
      if (err instanceof ApiError && err.status === 409) operationId.current = null;
      setError(describeError(err));
      setCreating(false);
    }
  };

  const option = (id: BuiltInStarterId | null, name: string) => (
    <label key={id ?? "blank"} className="new-book-starter">
      <input
        type="radio"
        name="new-book-starter"
        checked={starter === id}
        onChange={() => { setStarter(id); changed(); }}
      />
      <span>{name}</span>
    </label>
  );

  return (
    <form className="new-book" onSubmit={create}>
      <label htmlFor="new-title" className="new-book-label">{label}</label>
      <div className="new-book-row">
        <input
          id="new-title"
          value={title}
          readOnly={creating}
          onChange={(e) => { setTitle(e.target.value); changed(); }}
          placeholder="Untitled novel"
          maxLength={200}
        />
        <button className="btn btn-lamp" type="submit" disabled={creating || needsConnection}>
          {creating ? "Creating…" : "Create novel"}
        </button>
      </div>
      <fieldset className="new-book-starters" disabled={creating} aria-describedby="new-book-makes">
        <legend>Start with</legend>
        {option(null, "Blank")}
        {BUILT_IN_STARTERS.map(({ id, name }) => option(id, name))}
      </fieldset>
      <p id="new-book-makes" className="new-book-makes">{outline ? outlineCounts(outline) : "One empty chapter."}</p>
      {needsConnection && <p className="new-book-note" role="status">{NEEDS_CONNECTION}</p>}
      {error && <p className="new-book-note new-book-error" role="alert">{error}</p>}
      {onImport && (
        <button type="button" className="btn btn-quiet new-book-import" onClick={onImport}>
          Import a manuscript
        </button>
      )}
    </form>
  );
}

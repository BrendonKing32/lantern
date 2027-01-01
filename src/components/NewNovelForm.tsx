import { useRef, useState, type FormEvent } from "react";
import { api, ApiError, describeError } from "../api";
import { navigate } from "../router";
import { BUILT_IN_STARTERS, builtInOutline, outlineCounts, shapeCounts, type BuiltInStarterId, type Starter } from "../../shared/starters";
import type { ProjectSummary } from "../../shared/types";

const NEEDS_CONNECTION = "Starting with an outline needs a connection. Reconnect to create this novel.";

interface Props {
  /** The title field's label. */
  label: string;
  disconnected: boolean;
  /** Every novel whose shape can be copied: those on the shelf and the archived ones. */
  novels: ProjectSummary[];
  /** Open the import dialog; absent offline. */
  onImport?: () => void;
}

/** The shelf's form for a new novel: blank, or from an outline starter (docs/design/outline-starters.md). */
export function NewNovelForm({ label, disconnected, novels, onImport }: Props) {
  const [title, setTitle] = useState("");
  const [choice, setChoice] = useState<BuiltInStarterId | "novel" | null>(null);
  const [novelId, setNovelId] = useState("");
  const [lengthsOnly, setLengthsOnly] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Kept while the same form is sent again, so a retry after a lost answer finds the same novel.
  const operationId = useRef<string | null>(null);
  const changed = () => {
    operationId.current = null;
    setError(null);
  };

  // A novel deleted from the shelf since it was chosen is no longer one to copy.
  const picked = choice === "novel" && !novels.length ? null : choice;
  const novel = novels.find((p) => p.id === novelId);
  const needsConnection = picked !== null && disconnected;

  const makes = () => {
    if (picked === null) return "One empty chapter.";
    if (picked !== "novel") return outlineCounts(builtInOutline(picked)!);
    return novel ? shapeCounts(novel.chapter_count) : "Choose a novel to copy the shape of.";
  };

  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (creating || needsConnection || (picked === "novel" && !novel)) return;
    setCreating(true);
    setError(null);
    const name = title.trim() || "Untitled novel";
    try {
      if (picked) {
        const starter: Starter = picked === "novel"
          ? { kind: "novel", projectId: novelId, lengthsOnly }
          : { kind: "built-in", id: picked };
        operationId.current ??= crypto.randomUUID();
        const p = await api.createProject(name, { starter, operationId: operationId.current });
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

  const option = (id: typeof choice, name: string) => (
    <label key={id ?? "blank"} className={id === "novel" ? "new-book-starter new-book-starter-novel" : "new-book-starter"}>
      <input
        type="radio"
        name="new-book-starter"
        checked={picked === id}
        onChange={() => { setChoice(id); changed(); }}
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
        {novels.length > 0 && option("novel", "The shape of one of my novels…")}
      </fieldset>
      {picked === "novel" && (
        <div className="new-book-shape">
          <select
            aria-label="Novel to copy the shape of"
            required
            disabled={creating}
            value={novel ? novelId : ""}
            onChange={(e) => { setNovelId(e.target.value); changed(); }}
          >
            <option value="" disabled>Choose a novel</option>
            {novels.map((p) => <option key={p.id} value={p.id}>{p.archived_at ? `${p.title} (archived)` : p.title}</option>)}
          </select>
          <label className="new-book-starter">
            <input
              type="checkbox"
              disabled={creating}
              checked={lengthsOnly}
              onChange={(e) => { setLengthsOnly(e.target.checked); changed(); }}
            />
            <span>Leave out what happened there</span>
          </label>
        </div>
      )}
      <p id="new-book-makes" className="new-book-makes">{makes()}</p>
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

import { useEffect, useMemo, useRef, useState } from "react";
import {
  COLOR_TOKENS,
  MAX_NAME,
  contrastChecks,
  isCustomId,
  newThemeId,
  normalizeHex,
  parseThemeCode,
  themeCode,
  type ColorKey,
  type CustomTheme,
  type ThemeColors,
} from "../customThemes";
import {
  BUILTIN_IDS,
  THEMES,
  applyColors,
  deleteCustomTheme,
  getCustomThemes,
  getTheme,
  readBuiltinColors,
  restoreTheme,
  saveCustomTheme,
  type BuiltinThemeId,
} from "../theme";
import { LanternMark } from "./LanternMark";

function builtinName(id: string): string {
  return THEMES.find((t) => t.id === id)?.name ?? "Lantern";
}

function freshTheme(base: BuiltinThemeId, existing: CustomTheme[]): CustomTheme {
  const taken = new Set(existing.map((t) => t.name));
  let name = `My ${builtinName(base)}`;
  for (let n = 2; taken.has(name); n++) name = `My ${builtinName(base)} ${n}`;
  return { id: newThemeId(), name, base, colors: readBuiltinColors(base) };
}

function startingDraft(): CustomTheme {
  const themes = getCustomThemes();
  const current = getTheme();
  const saved = themes.find((t) => t.id === current);
  if (saved) return saved;
  return freshTheme((BUILTIN_IDS.includes(current) ? current : "lantern") as BuiltinThemeId, themes);
}

/** The Theme designer page (#/themes): build a theme, see it on the whole app as you go, save it on this device. */
export function ThemeDesigner() {
  const [themes, setThemes] = useState<CustomTheme[]>(getCustomThemes);
  const [draft, setDraft] = useState<CustomTheme>(startingDraft);
  const [dirty, setDirty] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const [panel, setPanel] = useState<"none" | "export" | "import">("none");
  const [importText, setImportText] = useState("");
  const [importError, setImportError] = useState<string | null>(null);

  // The page is the preview: every edit shows on the whole app at once, and
  // leaving puts the saved theme back.
  useEffect(() => {
    applyColors(draft.base, draft.colors);
  }, [draft.base, draft.colors]);
  useEffect(() => restoreTheme, []);

  const isSaved = themes.some((t) => t.id === draft.id);
  const checks = useMemo(() => contrastChecks(draft.colors), [draft.colors]);
  const lowCount = checks.filter((c) => !c.ok).length;

  const confirmDiscard = () => !dirty || window.confirm("Leave without saving? Your changes to this theme will be lost.");

  const edit = (next: Partial<CustomTheme>) => {
    setDraft((d) => ({ ...d, ...next }));
    setDirty(true);
    setNotice(null);
  };

  const setColor = (key: ColorKey, value: string) => edit({ colors: { ...draft.colors, [key]: value } });

  const open = (theme: CustomTheme) => {
    if (theme.id === draft.id || !confirmDiscard()) return;
    setDraft(theme);
    setDirty(false);
    setNotice(null);
    setPanel("none");
  };

  const startNew = (base: BuiltinThemeId) => {
    if (!confirmDiscard()) return;
    setDraft(freshTheme(base, themes));
    setDirty(true);
    setNotice(null);
    setPanel("none");
  };

  const save = () => {
    const name = draft.name.trim();
    if (!name) {
      setNotice({ text: "Give the theme a name, then save.", error: true });
      return;
    }
    const theme = { ...draft, name };
    const result = saveCustomTheme(theme);
    if (!result.ok) {
      setNotice({ text: result.error, error: true });
      return;
    }
    setDraft(theme);
    setThemes(getCustomThemes());
    setDirty(false);
    setNotice({ text: `Saved. ${name} is now your theme on this device.` });
  };

  const remove = () => {
    if (!window.confirm(`Delete ${draft.name}? This can't be undone.`)) return;
    if (!deleteCustomTheme(draft.id)) {
      setNotice({ text: "This browser won't change its stored themes, so the theme wasn't deleted.", error: true });
      return;
    }
    const left = getCustomThemes();
    setThemes(left);
    setDraft(left[0] ?? freshTheme(BUILTIN_IDS.includes(draft.base) ? (draft.base as BuiltinThemeId) : "lantern", left));
    setDirty(!left[0]);
    setNotice({ text: `Deleted ${draft.name}.` });
  };

  const importCode = () => {
    const result = parseThemeCode(importText, BUILTIN_IDS);
    if ("error" in result) {
      setImportError(result.error);
      return;
    }
    if (!confirmDiscard()) return;
    setDraft(result.theme);
    setDirty(true);
    setImportText("");
    setImportError(null);
    setPanel("none");
    setNotice({ text: `Imported ${result.theme.name}. Save it to keep it on this device.` });
  };

  return (
    <div className="designer-page">
      <header className="changelog-top">
        <a
          className="home-link"
          href="#/"
          onClick={(e) => {
            if (!confirmDiscard()) e.preventDefault();
          }}
        >
          <LanternMark /> Back to shelf
        </a>
      </header>

      <h1>Theme designer</h1>
      <p className="changelog-intro">
        Start from one of Lantern's themes and change its colours. The whole app shows your changes as you make
        them. Themes are kept on this device; use a theme code to bring one to another device.
      </p>

      <div className="designer-layout">
        <nav className="designer-themes" aria-label="Your themes">
          <h2>Your themes</h2>
          {themes.length === 0 && <p className="designer-empty">None saved yet.</p>}
          <ul>
            {themes.map((t) => (
              <li key={t.id}>
                <button
                  className={`designer-theme-btn${t.id === draft.id ? " is-on" : ""}`}
                  aria-current={t.id === draft.id ? "true" : undefined}
                  onClick={() => open(t)}
                >
                  <Swatches colors={t.colors} />
                  <span>{t.name}</span>
                </button>
              </li>
            ))}
          </ul>
          <label className="designer-field">
            <span>New theme from</span>
            <select
              className="designer-select"
              value=""
              onChange={(e) => e.target.value && startNew(e.target.value as BuiltinThemeId)}
            >
              <option value="">Choose a theme…</option>
              {THEMES.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
          <button className="btn btn-quiet" onClick={() => setPanel(panel === "import" ? "none" : "import")}>
            Import theme code
          </button>
        </nav>

        <section className="designer-editor" aria-label="Edit theme">
          <div className="designer-head">
            <label className="designer-field designer-name">
              <span>Name</span>
              <input
                value={draft.name}
                maxLength={MAX_NAME}
                onChange={(e) => edit({ name: e.target.value })}
              />
            </label>
            <p className="designer-base">
              Starts from <strong>{builtinName(draft.base)}</strong>
              {!isSaved && " · not saved yet"}
              {isSaved && dirty && " · unsaved changes"}
            </p>
          </div>

          {panel === "import" && (
            <div className="designer-panel">
              <label className="designer-field">
                <span>Paste a theme code</span>
                <textarea
                  rows={4}
                  value={importText}
                  onChange={(e) => {
                    setImportText(e.target.value);
                    setImportError(null);
                  }}
                />
              </label>
              {importError && <p className="designer-error" role="alert">{importError}</p>}
              <div className="designer-actions">
                <button className="btn" disabled={!importText.trim()} onClick={importCode}>
                  Import
                </button>
                <button className="btn btn-quiet" onClick={() => setPanel("none")}>
                  Cancel
                </button>
              </div>
            </div>
          )}

          {panel === "export" && <ExportPanel theme={draft} onClose={() => setPanel("none")} />}

          {(["Room", "Text", "Accents"] as const).map((group) => (
            <fieldset key={group} className="designer-group">
              <legend>{group}</legend>
              {COLOR_TOKENS.filter((t) => t.group === group).map((t) => (
                <ColorField
                  key={t.key}
                  label={t.label}
                  hint={t.hint}
                  value={draft.colors[t.key]}
                  onChange={(v) => setColor(t.key, v)}
                />
              ))}
            </fieldset>
          ))}

          <div className="designer-actions designer-save">
            <button className="btn btn-lamp" onClick={save} disabled={isSaved && !dirty}>
              {isSaved ? "Save changes" : "Save theme"}
            </button>
            <button
              className="btn btn-quiet"
              disabled={!dirty}
              onClick={() => {
                const saved = themes.find((t) => t.id === draft.id);
                setDraft(saved ?? { ...draft, colors: readBuiltinColors(draft.base as BuiltinThemeId) });
                setDirty(!saved);
                setNotice(null);
              }}
            >
              {isSaved ? "Undo changes" : `Reset to ${builtinName(draft.base)}`}
            </button>
            <button className="btn btn-quiet" onClick={() => setPanel(panel === "export" ? "none" : "export")}>
              Export theme code
            </button>
            {isSaved && isCustomId(draft.id) && (
              <button className="btn btn-quiet designer-delete" onClick={remove}>
                Delete
              </button>
            )}
          </div>
          {notice && (
            <p className={notice.error ? "designer-error" : "designer-note"} role={notice.error ? "alert" : "status"}>
              {notice.text}
            </p>
          )}
        </section>

        <aside className="designer-side" aria-label="Preview and readability">
          <ThemePreview />
          <Readability checks={checks} lowCount={lowCount} />
        </aside>
      </div>
    </div>
  );
}

function Swatches({ colors }: { colors: ThemeColors }) {
  return (
    <span className="designer-swatches" aria-hidden="true">
      {(["night", "shade", "page-text", "lamp"] as const).map((k) => (
        <span key={k} style={{ background: colors[k] }} />
      ))}
    </span>
  );
}

function ColorField({
  label,
  hint,
  value,
  onChange,
}: {
  label: string;
  hint: string;
  value: string;
  onChange: (hex: string) => void;
}) {
  const [text, setText] = useState(value);
  const [focused, setFocused] = useState(false);
  // Follow outside changes (picker, reset, switching themes) unless the writer is typing here.
  useEffect(() => {
    if (!focused) setText(value);
  }, [value, focused]);
  const valid = normalizeHex(text) !== null;

  return (
    <div className="designer-color">
      <input
        type="color"
        aria-label={`${label} colour picker`}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <div className="designer-color-text">
        <label>
          <span className="designer-color-label">{label}</span>
          <input
            className={valid ? undefined : "is-invalid"}
            value={text}
            spellCheck={false}
            aria-invalid={!valid || undefined}
            onFocus={() => setFocused(true)}
            onBlur={() => {
              setFocused(false);
              setText(value);
            }}
            onChange={(e) => {
              setText(e.target.value);
              const hex = normalizeHex(e.target.value);
              if (hex) onChange(hex);
            }}
          />
        </label>
        <span className="designer-hint">{hint}</span>
      </div>
    </div>
  );
}

function ExportPanel({ theme, onClose }: { theme: CustomTheme; onClose: () => void }) {
  const code = themeCode(theme);
  const [copied, setCopied] = useState<"no" | "yes" | "failed">("no");
  const ref = useRef<HTMLTextAreaElement>(null);

  return (
    <div className="designer-panel">
      <label className="designer-field">
        <span>Theme code for {theme.name}</span>
        <textarea ref={ref} rows={4} readOnly value={code} onFocus={(e) => e.currentTarget.select()} />
      </label>
      <p className="designer-hint">
        Paste this into <strong>Import theme code</strong> in the Theme designer on another device.
      </p>
      <div className="designer-actions">
        <button
          className="btn"
          onClick={() => {
            navigator.clipboard?.writeText(code).then(
              () => setCopied("yes"),
              () => {
                ref.current?.select();
                setCopied("failed");
              },
            ) ?? setCopied("failed");
          }}
        >
          {copied === "yes" ? "Copied" : "Copy"}
        </button>
        <button className="btn btn-quiet" onClick={onClose}>
          Close
        </button>
      </div>
      {copied === "failed" && <p className="designer-hint">Copying didn't work here. The code is selected; copy it yourself.</p>}
    </div>
  );
}

/** A small slice of the app, drawn with the live tokens. */
export function ThemePreview() {
  return (
    <div className="designer-preview" aria-label="Preview">
      <div className="designer-preview-bar">
        <span className="designer-preview-title">Chapter 3 · The Ferry</span>
        <span className="designer-preview-chip">Drafting</span>
      </div>
      <div className="designer-preview-page">
        <p>
          <span className="designer-preview-mark">## </span>
          <strong>Crossing</strong>
        </p>
        <p>
          The lamp on the bow swung once, and Mara saw the far shore for the first time:{" "}
          <span className="designer-preview-mark">*</span>
          <em>low, grey, waiting</em>
          <span className="designer-preview-mark">*</span>.
        </p>
      </div>
      <p className="designer-preview-soft">1,204 words · 2 scenes</p>
      <p className="designer-preview-faint">Saved a moment ago</p>
      <div className="designer-preview-row">
        <span className="designer-preview-btn">Accept draft</span>
        <span className="designer-preview-link">Open in History</span>
      </div>
      <p className="designer-preview-warn">Mara can't be on the ferry and at the inn on Day 3.</p>
      <p className="designer-preview-done">Daily goal met</p>
    </div>
  );
}

function Readability({ checks, lowCount }: { checks: ReturnType<typeof contrastChecks>; lowCount: number }) {
  return (
    <section className="designer-checks" aria-label="Readability">
      <h2>Readability</h2>
      <p className="designer-hint">
        {lowCount === 0
          ? "Every pair is easy to read."
          : `${lowCount} ${lowCount === 1 ? "pair is" : "pairs are"} hard to read. You can still save the theme.`}
      </p>
      <ul>
        {checks.map((c) => (
          <li key={c.label} className={c.ok ? "is-ok" : "is-low"}>
            <span>{c.label}</span>
            <span className="designer-ratio">
              {c.ratio.toFixed(1)}:1 {c.ok ? "" : `· needs ${c.min}:1`}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

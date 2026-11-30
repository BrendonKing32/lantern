import { useEffect, useState } from "react";
import { THEMES, getCustomThemes, getTheme, onThemeChange, setTheme, type ThemeId } from "../theme";

const DESIGN = "__design";

export function ThemePicker() {
  const [theme, setLocal] = useState<ThemeId>(getTheme);
  const [custom, setCustom] = useState(getCustomThemes);
  useEffect(
    () => onThemeChange((t) => {
      setLocal(t);
      setCustom(getCustomThemes());
    }),
    [],
  );

  return (
    <select
      className="theme-picker"
      aria-label="Theme"
      title="Theme"
      value={theme}
      onChange={(e) => {
        if (e.target.value === DESIGN) {
          window.location.hash = "#/themes";
          return;
        }
        setTheme(e.target.value);
      }}
    >
      {THEMES.map((t) => (
        <option key={t.id} value={t.id}>
          {t.name}
        </option>
      ))}
      {custom.length > 0 && (
        <optgroup label="Your themes">
          {custom.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </optgroup>
      )}
      <option value={DESIGN}>Design a theme…</option>
    </select>
  );
}

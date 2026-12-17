# Theme designer

> **Status: Shipped** — [implementation commit](https://github.com/BrendonKing32/lantern/commit/f79219e).

Lantern ships eight colour themes. The Theme designer lets the writer make their own, starting from
one of those, and see it on the whole app while they work.

## Decisions

1. **A custom theme starts from a built-in theme.** It keeps that theme's `data-theme` attribute, so
   any rule in `styles.css` keyed to it (Parchment's cream cards, say) still applies, and overrides
   the colour tokens with inline custom properties on `<html>`.
2. **The writer sets 13 colours; the rest are worked out.** Background (`--night`), panels
   (`--shade`), chips, lines (`--rule`), manuscript text (`--page-text`), interface text (`--wick`),
   soft and faint text, markdown marks, lamp, text on lamp, warnings (`--rose`) and done (`--sage`).
   `--lamp-hover`, the `*-rgb` triplets, `--selection` and `color-scheme` are derived
   (`themeProperties` in `src/customThemes.ts`), so a theme can't half-match itself. A background
   with luminance above 0.4 makes the theme light.
3. **The page is the preview.** Every edit applies to the whole app at once; a small sample beside
   the controls shows the tokens that page doesn't use (lamp buttons, warnings, markdown marks).
   Leaving the designer without saving puts the saved theme back.
4. **Readability warns; it doesn't block.** Eight pairs the app relies on are checked against WCAG
   contrast (7:1 for manuscript text, 4.5:1 for other text, 3:1 for lamp links, 2:1 for markdown
   marks). Low pairs are flagged, and the theme can still be saved. The theme menu is always on
   screen, so an unreadable theme is one click from undone.
5. **Themes live on this device,** like the built-in choice (`localStorage`, `lantern:custom-themes`,
   up to 30). A **theme code** (JSON with the name, base and colours) moves one to another device.
   Imports and stored entries are validated with zod; every colour must be a hex code, so nothing
   but a colour ever reaches a CSS property.
6. **No new app colours.** The designer's own UI uses the existing tokens.

## Not in this item

- Syncing custom themes through the account. The theme code covers moving one by hand; syncing
  would need a table and an API, and the built-in choice isn't synced either.
- Fonts and sizes. The designer is about colour.

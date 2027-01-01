# One-row desk bar on tablets in portrait: implementation spec

> **Status: Shipped** — [implementation commit](https://github.com/BrendonKing32/lantern/commit/544bd7e).
> [`ui-refinements.md`](ui-refinements.md) later raised both breakpoints and
> gave phones the **View** menu too.

On an iPad in landscape the desk bar is one row (the theme menu moved into **More** and the
buttons sit closer). In portrait it still drops onto two rows: the views sit in a switch
that is wider than the screen leaves room for. This spec replaces the switch with a **View** menu
wherever it can't fit, so the bar is one row on every common tablet size.

Do it as **one pull request**. If this spec is wrong against the code, say so in the pull request
instead of inventing a different design. `npm test`, `npm run typecheck` and `npx vite build` must
pass, and the Playwright tests in CI.

## 1. Where it stands

Widths measured in Chromium with Instrument Sans loaded, Write view, after the compact bar
(801–1439px) shipped:

| Piece | Width |
|---|---|
| **Chapters** (drawer widths, 1024px and below) | 87px |
| View switch (seven views, before Revision pass) | 574px |
| **Search**, **Focus**, **Tools**, **More** | 285px |
| Bar padding and gaps | about 40px |

Before Revision pass, the seven-view switch fit when the bar had about 990px (drawer widths, with
**Chapters**) or about 900px (sidebar widths, without it):

| Screen | Bar width | Before the View menu |
|---|---|---|
| iPad mini portrait, 744×1133 | 744px | wraps |
| iPad Air 11" / iPad portrait, 820×1180 | 820px | wraps |
| iPad Pro 11" portrait, 834×1194 | 834px | wraps |
| iPad Air 13" portrait, 1024×1366 | 1024px | one row |
| iPad mini landscape, 1133×744 | 861px (beside the sidebar) | wraps |
| iPad Air 11" landscape, 1180×820 | 908px (beside the sidebar) | one row |

Moving **Search** and **Focus** into menus isn't enough (87 + 574 + about 150 is still over 820),
and a scrolling switch hides views off the edge. A menu is the only change that fits every row
above.

## 2. Decisions

1. **One View menu in place of the switch, where the switch can't fit.** It replaces the switch
   at `(min-width: 601px) and (max-width: 1299px)`. Revision pass adds a view, so this wider
   range keeps the switch from wrapping at smaller laptop widths.
   Keep that query in one constant beside `THEME_IN_MORE` in `ProjectView.tsx`, with a matching
   comment in `styles.css`. Wider screens keep the switch, so the iPad Air landscape bar and the
   desktop bar don't change. Phones (600px and below) keep the views under **More**, as they do
   now.
2. **It shows where you are.** The menu's button reads the current view (**Write**, **Corkboard**,
   **Scenes**, **Timeline**, **Story Guide**, **Submissions**, **Analytics**), with the chevron the
   other desk menus use. Its accessible name is "View: Write" (and so on). **Search** is a view
   too but has its own button, and while it's open no view in the switch is lit; so while
   **Search** is open the menu's button reads **View** and no item is marked as on.
3. **The menu is the same controls as the switch.** Its items are `viewButtons`, with
   `aria-pressed` and the lamp colour on the current view, and choosing one calls `setView` as the
   switch does. Choosing a view closes the menu; choosing the current one just closes it.
4. **The bar keeps one shape in every view.** Use the menu at these widths in every view, even
   ones without **Tools** and **Focus** where the switch might squeeze in. Otherwise the bar would
   change shape as the writer moves between views.
5. **It behaves like Tools and More.** It's a `details.desk-more` with a `.desk-more-menu`. Opening
   any of the three desk menus closes the other two. A click outside or Escape closes it, and
   Escape puts focus back on its button. Generalise `closeSiblingMenu`, `closeMoreMenu` and the
   `menus()` list in the outside-click/Escape effect from two menus to three; don't add a fourth
   copy of that logic.
6. **It opens from the left.** The menu sits at the left of the bar, beside **Chapters**, so its
   panel aligns to the button's left edge (a modifier class on `.desk-more-menu`). The existing
   menus align right. On the narrowest width in range (601px) the panel must not run off either
   edge.
7. **Overdue replies stay visible.** The **Submissions** item keeps its overdue count. While the
   menu is closed and replies are overdue, the button shows the dot that **More** uses for unseen
   AI changes (`has-news`), with visually hidden text ("3 replies overdue"). Use one count, worded
   as the item words it.
8. **No new colours, tokens or dependencies.** Reuse `.desk-more`, `.desk-more-menu`, `.btn`,
   `.is-on`, `has-news` and the motion tokens. Every theme, including Parchment, stays readable.

## 3. Behaviour to keep

- Switching views through the menu keeps everything switching through the switch does: the
  remembered view per novel, the editor place kept for **Story Guide**'s **Back to** link, the
  `.view-stage` settling in (and staying still between **Scenes** and **Timeline**).
- Rotating the device or resizing across a breakpoint swaps between switch and menu without
  changing the view, and closes the menu if it was open.
- With larger text, the bar may still wrap; nothing is clipped or pushed off screen.
- Focus mode hides the bar as it does today. The drawer, **Chapters** and its focus handling
  don't change.
- Touch targets stay at least 44px tall at these widths (the touch rules in `styles.css` apply to
  the menu's button and items).

## 4. Tests

- **Playwright** (`e2e/`, using `newChapter` and `openChapter` from `e2e/lantern.ts`):
  - At 820×1180 and 1133×744: the desk bar is one row (its height is under twice the height of
    **More**'s button), the view switch isn't shown, and the menu reads **Write**.
  - Choose **Story Guide** from the menu: the Story Guide opens, the button reads **Story Guide**,
    the menu is closed. Opening **Tools** while the menu is open closes it. Escape closes it and
    focuses its button.
  - At 1300×800 and 1440×900: the switch is shown and there is no View menu.
  - At 390×844 (phone): the views are still under **More**.
- **Vitest** (`ProjectView.test.tsx`), if the existing tests can stub `matchMedia`: the button's
  accessible name follows the view, and reads **View** with no item pressed while **Search** is
  open.
- **Manual**, on an iPad or the simulator, in portrait and landscape and in a light and a dark
  theme: the bar is one row, the panel stays on screen, touch works, and with Safari's text size
  increased the bar wraps rather than clips. Measure the room left at 1000px and 1170px (the
  narrowest widths that keep the switch); if either is under 8px, move the breakpoint and say so
  in the pull request.

## 5. README

Update **Using it**: on tablets in portrait (and smaller tablets in landscape), the views are in
the **View** menu at the left of the desk bar.

## Not in this item

- Changing which views exist, their order or their names.
- Moving **Search** into the View menu. It keeps its own button beside **Focus**.
- The phone bar. It already keeps the views under **More**.

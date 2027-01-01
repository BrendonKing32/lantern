# UI refinements: implementation spec

> **Status: In progress.** Step 1 ships with the pull request that added this spec.

A look through every view at desktop and phone size found nine things to tidy: three plain faults,
three menus or panels that take more room than they should, and three places where the views don't
match. None adds a feature, changes stored data, touches chapter text or needs a migration.

Implement one numbered step per pull request, in any order except that step 3 follows step 2. Each
must leave `main` working: `npm test`, `npm run typecheck` and `npx vite build` pass, and so do the
browser tests in CI. If the code no longer matches this spec, say so in the pull request rather than
redesigning around it. Conventions are in
[`.github/copilot-instructions.md`](../../.github/copilot-instructions.md).

| Step | What the writer sees |
|---|---|
| 1. Three faults | The desk bar stays on one row, the activity caption is true in every theme, and the **Story Guide** starts at the top |
| 2. Tools in groups | **Tools** has headings, and shows its shortcuts |
| 3. Views on a phone | A **View** menu in the phone's bar, and a shorter **More** |
| 4. Novels first on the shelf | The activity calendar folds away under today's words |
| 5. Matching views | One heading style and one set of margins |
| 6. Empty views and the planned-card menu | Empty views offer the next step; the menu looks like the others |

## Rules for every step

- No new colours or dependencies. Every theme, including Parchment and GitHub Light, stays readable.
- Every control keeps its name, so the user guide and the browser tests still find it, unless the
  step says otherwise.
- Touch targets stay at least 44px tall on touch screens, and the keyboard reaches everything it
  reaches today.
- Check each step in a light and a dark theme, at 390, 820, 1100 and 1440 pixels wide, with the
  chapter list shown and hidden.

## Step 1: three faults

### 1a. The desk bar changes height between views

In **Write** the bar also holds **Focus** and **Tools**, so it can wrap onto two rows while every
other view fits on one, and the page jumps as the writer changes view. Measured in Chromium in
**Write**, beside the chapter list (272px):

| Layout | Switch | Actions | Bar needs, with gaps and padding | Window needs |
|---|---|---|---|---|
| Compact, theme menu in **More** | 739px | 285px | about 1,061px | about 1,333px |
| Full, theme menu in the bar | 782px | 492px | about 1,320px | about 1,592px |

The full bar starts at 1,440px and the switch at 1,300px, so both wrap just above their breakpoint.
Overdue replies add a count to **Submissions**, and a scrollbar can take about 15px.

- `THEME_IN_MORE` becomes `(max-width: 1639px)`, with the compact bar's media query in
  `desk-bar.css` to match.
- `VIEW_MENU` becomes `(min-width: 601px) and (max-width: 1379px)`.

The breakpoints follow the window, not the room left when the chapter list is hidden, so hiding the
list doesn't change the bar's shape.

### 1b. The activity caption is wrong in dark themes

The caption under the writing activity calendar says "Darker means more net words", but the shades
are the lamp colour at rising strength: busier days are brighter in a dark theme and darker in a
light one. Say *stronger*, *strongest* and *faintest*, which hold in both.

### 1c. The Story Guide starts a third of the way down

`.bible` fills the height of the desk, and its grid shares the spare height between the top row
(**Back to**, **List**, **Map**) and the list. Pack the rows at the top with
`align-content: start`. The series **Story Guide** uses the same rule.

**Tests.** Playwright: the bar is one row in **Write** at 1380, 1440, 1639 and 1640 pixels wide, and
as tall as in **Corkboard**; the **Story Guide**'s search box is near the top at desktop and phone
sizes. Vitest: the caption.

## Step 2: Tools in groups

**Tools** is fifteen items in one list. Put them in four groups with headings, in this order:

| Heading | Items |
|---|---|
| **Panels** | **History**, **Notes**, **Cuts**, **Reference** |
| **This chapter** | **Add note**, **Set aside**, **Split chapter here**, **Read aloud** |
| **Checking** | **Check**, **Grammar problems**, Grammar checking, Prose lens |
| **Writing** | **Scene labels**, **Pomodoro timer**, **Markdown shortcuts** |

1. Each group is a `role="group"` labelled by its heading. Headings use the small capitals style of
   the **Story Guide** list (`.bible-group h3`). They replace the divider inside **Tools**.
2. Items with a shortcut show it at the right, in the faint text colour: **Add note** (Ctrl+Alt+M),
   **Set aside** (Ctrl+Alt+A), **Read aloud** (Ctrl+Alt+P), **Grammar problems** (F8),
   **Pomodoro timer** (Ctrl+Alt+O) and **Markdown shortcuts** (Ctrl+Shift+/). On a Mac they show ⌘⌥M
   and so on; put the choice in one small helper. The shortcut is `aria-hidden`, and the button
   carries `aria-keyshortcuts`, so its accessible name doesn't change. Leave them out on phones.
3. Everything fits without scrolling at 1100×700. If it doesn't, tighten the rows on devices with a
   mouse before letting the menu scroll. A shorter window scrolls the menu, not the page.
4. On a phone the same groups appear where the tools do now, under **More**.

**Tests.** Playwright: each group holds the items above, the existing tests still find every tool by
name, and the menu fits at 1100×700. Vitest: the shortcut helper on a Mac and elsewhere.

**User guide.** Regroup the list of tools in **A quieter desk**.

## Step 3: views on a phone

On a phone, **More** holds the nine views, **Search**, **Focus**, the theme, the novel's settings
and, in **Write**, every tool. It fills the screen, and nothing on the bar says which view is open.

1. Show the **View** menu on phones too, between **Chapters** and **Edit** / **Done**. It is the
   menu tablets have ([spec](tablet-view-menu.md)): it reads the current view, and has the overdue
   dot and its hidden text.
2. Take the views out of **More**. **Search**, **Focus** and the theme stay there.
3. In **Write** on a phone, **Tools** gets no button of its own: there isn't room. Its groups stay
   under **More**, below the novel's items.
4. The bar stays on one row at 360px wide at the default text size, in every view and with
   **Done** showing. The View button may shrink and end its label with an ellipsis; **Chapters**,
   **Edit** / **Done** and **More** may not. Larger text still wraps rather than clips.
5. The menu opens below the bar, as **More** does on a phone, and stays on screen.

This reverses "Phones keep the views under **More**" in the tablet spec. Add a note there, and
change the phone tests in `view-menu.spec.ts` and `phone.spec.ts` that expect it.

**Tests.** Playwright at 390×844 and 360×740: one row in **Write** (reading and editing) and in
**Revision pass**, the longest name; changing view from the menu; opening one menu closes the other;
the bar stays in reach over an open panel.

**User guide.** **Phones**.

## Step 4: novels first on the shelf

The activity panel fills most of the first screen, so on a phone one novel shows below it.

1. Always shown: today's words, the goal meter, the streak and **Set a daily goal** /
   **Change goal**.
2. Everything else goes in a `details` headed **Writing activity**, closed at first: the calendar,
   its caption, **Inspect a date** and **Count revising toward my streak**. Use the chevron the
   novel's word count uses (`.book-progress`).
3. Lantern remembers on the device whether it's open, in `localStorage` with the usual `try` /
   `catch`.
4. An error from **Count revising toward my streak** shows outside the `details`, so closing it
   can't hide the message.

**Tests.** Vitest: the closed panel's contents. Playwright: open it, reload, and it's still open; at
390×844 with two novels on the shelf, both titles are on the first screen.

**User guide.** **Daily goal and streak**, and the calendar wherever it's described.

## Step 5: matching views

Headings use two fonts, side margins run from 8px to 24px, and two views have no heading.

1. Every view's main heading uses one class, `.view-title`, taking **Revision pass**'s type: the
   prose font, weight 500, 1.35rem. That changes **Analytics** and **To-do** most.
2. Add a heading to **Corkboard**, above its hint. In the **Story Guide**, the heading joins the top
   row with **List** and **Map**. **Submissions** gets one above its tabs. In **Analytics** the
   heading moves above **Writing** and **Book**, and **Book** loses its own.
3. Every view has the same padding: 1.5rem at the top and sides, and 1rem at the sides at 600px and
   below. Maximum widths don't change; a board needs more room than a form.
4. Headings are `h2`, one per view, and the levels below them don't skip.
5. The chapter page in **Write**, **Search** results and the series pages keep their layout.

**Tests.** Playwright: every view except **Write** has one `.view-title` that names it, all starting
at the same height below the bar at 390 and 1440 pixels wide.

## Step 6: empty views and the planned-card menu

1. **Timeline**, with no scene that has a story time: keep the sentence and add an **Open Scenes**
   button.
2. **Submissions**, with nobody on **Where to submit**: the lamp button reads **Add someone to
   submit to** and opens that tab, in place of the disabled **Record a submission**. Once there is
   someone, **Record a submission** is back as it is now. Offline, it keeps today's message.
3. **Revision pass**, with nothing waiting: add a sentence on what would appear there and where it
   comes from: notes, review links, checks and AI drafts.
4. **To-do**, with no tasks: no change. It already leads with **Add task**.
5. In **Scenes**, style "This is… **Choose a planned card**" as `.scene-place select` is, by sharing
   the rule. When the chapter has no planned cards to choose, leave the menu out: it has nothing
   in it.

**Tests.** Playwright: each empty view's button goes where it says; the planned-card menu appears
only when there's a card to choose, and still links it. Update any test that expects the disabled
**Record a submission** button.

**User guide.** **Submissions** and **Scenes**, where they describe these controls.

## Not in this spec

- Changing which views exist, their order or their names.
- New themes, or changes to a theme's colours.
- Moving anything between **Tools** and **More**.

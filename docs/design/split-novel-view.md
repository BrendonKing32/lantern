# Split the novel view: implementation spec

> **Status: Shipped** — [PR #297](https://github.com/BrendonKing32/lantern/pull/297),
> [PR #300](https://github.com/BrendonKing32/lantern/pull/300), and
> [PR #296](https://github.com/BrendonKing32/lantern/pull/296) implement the three steps. See the
> [roadmap](../roadmap.md#split-the-novel-view) for the measured result.

Split the novel view into smaller pieces and defer secondary views without changing how the writer
uses Lantern. Implement one numbered step per pull request, in order. Each step must leave `main`
working: `npm test`, `npm run typecheck`, and `npx vite build` pass. Run the relevant browser tests
specified below. If the code no longer matches this spec, describe the difference in the pull
request instead of inventing a different design.

Repository conventions are in [`.github/copilot-instructions.md`](../../.github/copilot-instructions.md).
This is not a redesign, a new caching system for manuscript data, or a change to the API.

## 1. Decisions

1. **The writer's text and saves do not change.** Keep IndexedDB drafts, save timing, version
   checks, History, conflict choices, daily words, and error handling as they are. A refactor
   must not replace unsaved text, start a second save, or change which device's text wins.
2. **Navigation and lifetimes stay the same.** Keep remembered views and chapter selection,
   one-time shelf navigation and capture links, back-to-chapter position, phone reading/editing
   mode, keyboard focus, menus, panels, and the current editor mount/unmount behavior. In
   particular, changing away from **Write** unmounts the editor today; do not keep a second
   hidden editor or remount it merely because a secondary chunk loads.
3. **Shared state stays shared.** Scene listings serve **Scenes**, **Timeline** and
   **Corkboard**; Story Guide entries also serve editor links; chapter, milestone, attachment,
   offline and navigation state have consumers outside a single view. Keep one authoritative
   owner for each. A view-specific hook may receive that state and callbacks, but must not
   independently fetch or maintain a competing copy.
4. **Defer code, not the writing desk.** **Submissions**, **Timeline**, **Analytics** including
   **Book**, and the theme designer load as separate dynamic entry points. The theme designer is
   routed by `App.tsx`, not rendered by `ProjectView`; the theme picker remains immediately
   available. Do not eagerly import those view modules through another runtime import.
5. **Offline behavior is a requirement, not an optional optimization.** The service worker
   currently caches `/assets/` only after a request. Splitting a module must not make an
   otherwise available offline view fail merely because it was not visited online. Warm deferred
   assets in the background after the app is usable, without blocking the editor or changing
   existing data-availability and online-only rules. Do not cache API responses or manuscript
   text in the service worker.
6. **A failed chunk is not an empty view.** Show an accessible error with a way to leave the
   affected view and try again. A failure loading a secondary view must not take down the
   entire novel or discard a chapter draft. Do not require a page reload to get back to
   **Write**. A retry must actually retry a rejected module load, rather than re-rendering a
   permanently rejected `React.lazy` promise.
7. **Preserve the CSS cascade.** Move existing rules without changing selectors, values,
   specificity, relative cascade order, media queries, theme tokens, or global font loading.
   Shared rules stay shared. All built-in themes, including Parchment, and custom themes must
   remain readable. Do not introduce new colors.
8. **Measure the actual build.** Record the baseline and final production chunk graph and sizes;
   distinguish the initial critical path from background warming. A new filename alone is not
   evidence that code left the initial static dependency graph.

## 2. Current boundaries

- `App.tsx` already lazy-loads `ProjectView`; `main.tsx` calls `loadProjectView()` after page
  load to warm it. `ThemeDesigner` is a static import in `App.tsx`.
- `ProjectView.tsx` statically imports `SubmissionsView`, `TimelineView`, and `AnalyticsView`.
  `AnalyticsView` statically imports `BookStructure`. The novel view owns the navigation and
  editor lifecycle as well as shared data, including the scene listing and milestones.
- `setView` closes menus and panels, saves the editor place, resets phone editing and save status,
  and remembers the chosen view. **Scenes** and **Timeline** share the `view-stage` key. Scene
  data reloads on entry; **Corkboard** has its own existing scene-list fetch. Submissions'
  overdue count is also shown in the desk navigation, outside the view.
- `src/styles.css` contains global tokens, themes, shared controls and view rules interleaved with
  responsive and later override rules. `src/main.tsx` imports it and the bundled fonts. Moving
  just a named section to the end would change the cascade.
- The service worker in `public/sw.js` caches successfully requested hashed assets, not an
  automatically generated list of every chunk. Existing export code is also warmed in the
  background. Cached chapter data and cached app assets are separate concerns.

These are starting points, not fixed line numbers. Recheck them at the start of the named step.

## 3. Step 1: Defer secondary views

Create dynamic imports for `SubmissionsView`, `TimelineView`, `AnalyticsView` and `ThemeDesigner`.
Keep named exports or adapt them at the lazy boundary; do not change their public props. Splitting
**Book** separately from the rest of **Analytics** is not required: both may live in the
Analytics chunk. Shared dependencies may be factored into common chunks, but the four view
implementations must not be reachable through the initial static import graph of the app shell
or `ProjectView`.

Place loading and error boundaries around the deferred view, not around the whole desk or an
already mounted editor. Keep the existing `view-stage` identity and **Scenes**/**Timeline**
transition, navigation callbacks, focus behavior, loading and data error messages, and the
submissions overdue indicator. For the designer route, provide the same failure and recovery
properties without changing theme initialization or the picker's built-in/custom theme list.
Use existing screen-message styling for unavoidable code-loading feedback.

Warm all four deferred entry points and their transitive assets after the initial app/novel is
usable and the service worker can cache them. Handle first registration and a page that is not
yet controlled; retry warming after a connection returns if an attempt failed. Do not start a
new unbounded retry loop, cache a failed response, block opening **Write**, or treat HTTP/API
errors as offline. Warming must use the current build's assets and respect the service worker's
existing private-route exclusions. Preserve the existing ProjectView and export warm-up paths.

**Checks:**

- Inspect a production build manifest or equivalent transitive chunk graph: each of the four
  view modules is outside the shell and ProjectView *static* dependency closures. Record the
  sizes of those closures and the deferred chunks before and after, specifying raw/gzip units.
  Background downloads do not count as initial static dependencies; report them separately.
- Test successful first load, repeated entry, direct/remembered routes, and leaving a view while
  its import is pending. A rejected import shows a recoverable error, allows **Write**, and a
  subsequent successful retry opens the view.
- In a production-build browser test with a real service worker, start with a clean cache, visit
  online without opening each deferred view, wait for warming to finish, then go offline and
  reload. Open the novel and the deferred views; existing offline data/connection messages must
  still apply. Exercise first service-worker installation and retry after a failed warm-up.
  Verify **Write**, its draft and export continue to work offline. Test the designer from the
  shelf as well as navigation from a novel.
- Run the existing view-menu, phone, writing, theme and scene-label browser tests. Add focused
  coverage for the new loading, failure, retry and warm-up paths.

## 4. Step 2: Separate view-specific state

Extract cohesive state and handlers from `ProjectView` into typed hooks beside the components
they support. Work through **Corkboard**, **Scenes**/**Timeline**, **Story Guide**, **Search**,
**Submissions**, **Analytics** and **Revision pass**. Where a view already owns its own state,
keep it there rather than adding an empty hook. Keep the hooks mounted at the same effective
lifetime as their existing state: moving a hook into a conditionally mounted view must not
silently reset state or cancel work that currently survives a view switch.

`ProjectView` remains the layout and routing coordinator and owns genuinely cross-view state,
including the selected chapter and editor controls. Extract the scene-label snapshot logic from
the component file without changing its existing tests or refresh behavior. Pass explicit,
typed inputs and callbacks between hooks; avoid a new global store, event bus, or a duplicated
copy of the novel. Preserve request cancellation/late-response guards, loading and offline
fallbacks, and exactly when mutations, cache updates and notices occur.

In particular, keep scene moves and Undo, attachment counts, milestone comparison, the
Submissions overdue badge, Search replacement and opening a passage, Story Guide links and
return position, and Analytics' open-chapter/open-notes actions connected to the same shared
state. Keep `setView` side effects and one-time navigation semantics intact, even if extracted
to a navigation hook. No API, schema, database, or visual changes.

**Checks:**

- Keep the existing tests passing; add focused tests where extraction exposes a regression not
  already covered. Cover switching **Scenes** → **Timeline** → **Scenes**, a move and Undo,
  a capture/deep link, Story Guide return, Search replacement, Analytics opening notes, and
  Submissions' overdue count after a change.
- Exercise an unsaved chapter across view switches and offline/reconnect, and a two-device
  conflict; verify no extra save, lost draft, or changed conflict choice. Run the relevant
  existing browser tests, including `writing.spec.ts`, `view-menu.spec.ts`, `phone.spec.ts`,
  `capture.spec.ts`, and `scene-labels.spec.ts`.

## 5. Step 3: Split the stylesheet

Split `src/styles.css` into ordered, cohesive files for global tokens/themes, shared controls and
layout, and view-specific rules. Preserve the original cascade even where a later media query or
override applies to an earlier view: retain an explicit ordered import list or split into ordered
segments rather than moving a rule across another rule it can override. Keep the application
entry point loading all required CSS before the affected UI is painted; this step does not
require per-view CSS lazy loading. Keep fonts and theme initialization unchanged.

**Checks:**

- Compare the before/after ordered rules, including media queries, and confirm selectors and
  declarations are unchanged. Record the files and import order.
- Run the existing `themes.spec.ts`, `view-menu.spec.ts`, `phone.spec.ts`, and relevant view
  browser tests. Visually check Write, Scenes, Timeline, Submissions, Analytics and the theme
  designer at desktop, tablet and phone sizes in Parchment and a dark theme, including menus,
  dialogs, focus indicators, reduced motion and enlarged text. Record any manual checks not
  performed rather than claiming them.

## 6. Completion

After each step run `npm test`, `npm run typecheck`, and `npx vite build`, plus the browser tests
named for that step. Keep the existing tests; update an expectation only when it describes an
intentional loading boundary rather than a user-visible behavior. When all steps ship, update the
roadmap with their PR links and the measured result. The README's **Using it** section changes
only if user-visible behavior changes; loading or recovery copy must be documented if it changes
what a writer needs to do.

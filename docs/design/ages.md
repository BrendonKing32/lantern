# Ages and dates: implementation spec

> **Status: Built** in [PR #431](https://github.com/BrendonKing32/lantern/pull/431) (step 1) and [PR #441](https://github.com/BrendonKing32/lantern/pull/441) (step 2).
>
> Differences from the spec:
>
> - `ageAt` also returns a unit, years or months, since ages under two are in months. A vague birth date
>   can give a wide range: born `1862`, a scene in March 1863 says "2 to 14 months".
> - A year alone or after a month needs three figures (`0062` for 62). Otherwise "34" would be read as
>   the year 34, and "June 14" as June of the year 14. A year's hint reads "Read as the year 1862".
> - An entry's **Scenes** already shows the chapter beside each title, so the age joins it there:
>   "Chapter 1 · age 26".
> - **Timeline** rows didn't show **Characters**. They do when at least one of them has an age.
> - The count of scenes before someone was born also leads to each scene. In a novel's **Timeline** it
>   leaves out cards under **Unplaced**.
> - In the series' **Timeline**, ages come only from the series' entries. Where a novel has its own entry
>   of the same name, its cards show no age for it, since it may be someone else.
> - "34 on Day 1" on a series entry counts from each novel's own Day 1.
> - The series' **Timeline** still opens when the series' guide can't load, and says why there are no ages.
> - `get_story_entry` leaves `born` out for entries that aren't characters.
> - There is no `e2e/timeline.spec.ts`. The browser tests are in `e2e/scene-names.spec.ts` and
>   `e2e/series-views.spec.ts`.

Scene cards already say when a scene happens, and **Timeline** puts them in order. If Lantern also knew
when a character was born, it could say how old they are in every scene.

Do **one numbered step per pull request**, in order. Each must leave `main` working: `npm test`,
`npm run typecheck` and `npx vite build` pass, and so do the browser tests the step names. Update
[`docs/user-guide.md`](../user-guide.md) as each step says. If the code no longer matches this spec,
say so in the pull request rather than redesigning. Conventions are in
[`.github/copilot-instructions.md`](../../.github/copilot-instructions.md).

## 1. Decisions

1. **One field, Born,** on **Characters** in the novel's guide and the series' guide. It's typed in
   the writer's own words, as **When** is on a card, and Lantern says under it how it reads them.
2. **It reads only what is exact enough:** a year (`1862`), a month and year, a full date, or for
   stories told in day numbers an age on a day (`34 on Day 1`). Anything else is kept and not used.
3. **No false precision.** If the birthday isn't known, the age may be either of two, and it says
   "25 or 26".
4. **Ages are shown, never stored,** so they can't go stale.
5. **It flags only what can't be:** a character named on a card dated before they were born.
6. **The guide's words stay private,** as the rest of an entry is.

## 2. Storage

Take the next free migration number.

```sql
-- Lantern: when a character was born, in the writer's words, so their age can be worked out in each scene.
ALTER TABLE bible_entries ADD COLUMN born TEXT NOT NULL DEFAULT '';
ALTER TABLE series_entries ADD COLUMN born TEXT NOT NULL DEFAULT '';
```

- At most 80 characters. The entry routes take `born`, and refuse it on other kinds of entry unless
  it is empty. Changing an entry's kind keeps it out of sight rather than deleting it.
- The types and schemas give it `.default("")`, as does `story_guide` in the ZIP.
- Only the parser in `shared/` reads it. Nothing parsed is stored, unlike `story_at`, as nothing is
  sorted by it.

## 3. Working out an age

`shared/ages.ts` is pure:

```ts
export type Born =
  | { kind: "date"; earliest: number; latest: number }   // days since 0001-01-01, as in storyTime.ts
  | { kind: "day"; age: number; day: number };
export function parseBorn(text: string): Born | null;
/** A scene's `story_kind` and `story_at`. Null when the two can't be compared. */
export function ageAt(born: Born, scene): { from: number; to: number } | "not born" | null;
```

- Export the calendar functions `storyTime.ts` keeps to itself, rather than writing them again.
- A date and a day number are never mixed. `34 on Day 1` with a scene on Day 400 gives "35 or 36", as
  the birthday isn't known.
- "Not born" only when the scene is before the earliest possible birth date.
- Under two years old, the age is in months. Born on 29 February, a birthday is 1 March in other
  years.
- Who is in a scene comes from **POV** and **Characters** on its card, found in the guide by
  `nameResolver`. Names in the text aren't used.

## 4. In the app

- **Born** is under a character's other names. The hint reads "Read as 14 June 1862", or "Lantern
  can't place this, so it won't work out ages."
- A saved scene card, and each row in **Timeline**, says the ages after its names when the scene is
  dated: "Mara (26), Tom (30 or 31)". A name on a card says "not born yet" in `--rose` with the
  words, never by colour alone.
- **Timeline** counts them at the top, beside the point-of-view clashes: "1 scene before someone was
  born."
- **Scenes** under a character's entry gives the age in each: "The ferry, chapter 4: 26".
- The series **Timeline** does the same with the series' entries.
- All of it works offline from what the device has.

## 5. Steps

### Step 1: Born and ages in a novel

Sections 2 to 4 but for the series **Timeline**. Unit tests: leap years, each way of writing a date,
unknown birthdays on both sides of one, day numbers, and dates before year 1000. Worker tests: an
older backup, the ZIP, and a kind changed away and back. Extend `e2e/timeline.spec.ts`, or the file
that covers **Timeline** now. Guide: **Story guide** and **Timeline**.

### Step 2: The series timeline, and the connector

The series' **Timeline**. `get_story_entry` and `create_story_entry` carry `born`, and
`update_story_entry` can set it on the novel's own entries. Update the guide, `ai-connector.md` and
`mcp-tools.md`.

## 6. Out of scope

- When a character dies. It needs its own thought: the dead appear in flashbacks and memories.
- Invented calendars, or years before year 1.
- Ages of places and things.
- Checking ages written in the text, such as "she was nineteen".

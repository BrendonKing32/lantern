# Ages and dates: implementation spec

> **Status: Proposed.** Nothing here is built.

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

# Scene cards and the Story Guide: implementation spec

> **Status: Built.** Step 1 is [PR #410](https://github.com/BrendonKing32/lantern/pull/410), step 2 is
> [PR #411](https://github.com/BrendonKing32/lantern/pull/411) and step 3 is
> [PR #412](https://github.com/BrendonKing32/lantern/pull/412).
>
> Differences from the spec, in step 1:
>
> - **Analytics → Book** opening an entry, and its line about names being matched, are in section 3
>   but in no step. Step 1 has them.
> - Under **Character appearances** a name already opens its list of scenes, so the entry has its own
>   button, **Open in Story Guide**.
> - In **By point of view**, names with no entry share a lane when only capitals differ, as they
>   already did everywhere else.
> - `e2e/scene-names.spec.ts` starts in step 1. Step 2 extends it.
>
> In step 2:
>
> - No suggestion is chosen until an arrow key picks one, so Enter and Tab leave a new name as typed.
> - The card in **Scenes** has no **Keep open beside the page**: that pane is only in **Write**.
> - A name the Story Guide would have to change (over 120 characters, or with `[`, `]` or `|`) has no
>   **Add to the Story Guide**.
>
> In step 3:
>
> - A name with a comma, or over 100 characters, can't be another name, and an entry can have 30. The
>   line then says why in place of the button.
> - Renaming an entry in a series' own guide doesn't show the line: the scene cards and chapters of
>   the series' novels aren't all on the device to count.
> - The line doesn't show when the old name finds another entry, such as the series' own: those cards
>   and links aren't broken.

A scene card's **POV**, **Characters** and **Location** are typed by hand. "Mara" on one card and
"Mara Hale" on another count as two people in **Analytics**, **Timeline** can't see that they clash,
and Mara's **Story Guide** entry doesn't know which scenes she is in.

Do **one numbered step per pull request**, in order. Each must leave `main` working: `npm test`,
`npm run typecheck` and `npx vite build` pass, and so do the browser tests the step names. Update
the README's **Using it** section as each step says. If the code no longer matches this spec, say so
in the pull request rather than redesigning. Conventions are in
[`.github/copilot-instructions.md`](../../.github/copilot-instructions.md).

## 1. Decisions

1. **Names stay text, matched as links are.** A name on a card finds an entry the way `[[Name]]`
   does: by name or other name, ignoring case, the novel's entries before its series'. There is no
   migration, every card already written gains from it, and a card may name someone with no entry.
2. **The card keeps what was typed.** Lantern never rewrites "Mara" as "Mara Hale".
3. **Counted as one, shown by the entry's name.** Where names are grouped, those that find the same
   entry are one row, under the entry's name. Names with no entry are grouped by spelling, as now.
4. **Any kind of entry can match.** Suggestions put characters first for **POV** and **Characters**,
   and places first for **Location**.
5. **Renaming an entry offers to keep the old name.** That keeps cards and `[[links]]` working
   without touching either.
6. **Characters are separated by commas,** so a name with a comma can't be used there. Suggest
   another of its names without one, or leave it out.

## 2. Matching

Add `shared/sceneNames.ts`:

- `cardNames(scene)` gives the point of view, the location and the list of characters, trimmed, with
  repeats and empty ones dropped.
- `nameResolver(index)` takes a `guideIndex` and gives, for a typed name, `{ key, name, entry }`.
  `key` is the entry's id, or the lowercase name when there is none.

`measureBook` in `shared/structure.ts` takes the resolver and groups by `key`. `ShareRow` and
`CharacterAppearances` gain `entry_id: string | null`, with the schema change in `src/schemas.ts`
reading a missing one as `null`. `bookStructure` in the Worker loads both guides. The connector's
`get_book_structure` uses the same function, so its names change with it: leave `entry_id` in and
describe it in the tool's text.

`src/timeline.ts` uses it for the lanes in **By point of view** and for clashes. Two locations that
find the same entry aren't a clash.

## 3. In the app

**On a card**

- **POV**, **Characters** and **Location** suggest entries as the writer types, with the kind and
  **series** where it applies. In **Characters** the suggestions are for the name at the caret.
  Arrow keys move, Enter or Tab takes one, and Escape closes the list without closing the card.
- Typing a name that isn't suggested is fine and needs no extra step.
- On a saved card, a name with an entry is a button that opens the entry in the link peek. Others
  are plain text.
- **Add to the Story Guide** beside a name with no entry makes one, as a character or a place. It is
  in the card's editor, so finished cards stay quiet.

**On an entry,** a **Scenes** section comes after **Relationships**: "Point of view in 12, in 9
more, set here 0". Under it are the scenes in reading order with their chapter, each a button that
opens the card. Cards not in the text come last, marked **planned**. A series entry's card in a
novel shows that novel's scenes. It uses the scene list kept on the device, so it can be read
offline.

**Renaming:** when an entry's old name is on a scene card or in a `[[link]]`, and is no longer one
of its names, a line under the name says "3 scene cards and 5 links still say “Mara”." with **Keep
“Mara” as another name**. It goes away when the writer leaves the entry.

**In Analytics → Book,** names with an entry open it. The panel's line about adding names to cards
says that names in the guide are matched for you.

## 4. Steps

### Step 1: Count one person once

Section 2, with **Analytics**, **Timeline** and the connector. Unit tests: other names, case, series
entries, a novel entry that hides a series one, two characters on a card who are the same person, a
missing entry, and books with no guide at all, which give the same result as today apart from
`entry_id`. README: extend **Analytics** and **Timeline**.

### Step 2: Choose names on a card

The suggestions, the buttons and **Add to the Story Guide**. New `e2e/scene-names.spec.ts`: choose
with the keyboard and by touch, several characters, a name with a comma, a new name, and offline.
README: extend **Scenes**.

### Step 3: Scenes on an entry

The **Scenes** section and the renaming line. Extend the browser test and the README's **Story
guide**.

## 5. Out of scope

- Finding who is in a scene from its text. Mentions aren't the same as being there.
- Changing names on cards in bulk.
- Linking threads to entries.
- Writing entry ids through the connector. It already sets these fields as text.

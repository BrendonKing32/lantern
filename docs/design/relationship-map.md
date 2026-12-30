# Relationship map: implementation spec

> **Status: Built.** Step 1 is [PR #413](https://github.com/BrendonKing32/lantern/pull/413) and step 2 is
> [PR #414](https://github.com/BrendonKing32/lantern/pull/414).
>
> Differences from the spec, in step 1:
>
> - There is no `--text` colour. Names use `--wick`, the app's main text colour.
> - Every name has the same room on the map, two lines, so that renaming someone moves nobody. A longer
>   name is cut there and is whole in the lines below.
> - The list to choose an entry from is there at every width, not only on a phone.
> - With **Two steps**, the picture also has the lines between entries of the first circle, and the
>   lines below include those of each entry in it. Where one of those extra lines has no room for its
>   words, only the lines below have them.
> - Nothing slides or zooms gradually, whatever **Reduce motion** says.
>
> And in step 2:
>
> - Names are nudged apart within each group before the groups are placed, not after, so one group never
>   runs into another. Each group is also drawn in towards its middle, so that its names are large enough
>   to read.
> - Leaving a kind out of **Everyone** hides it and moves nobody. One entry's circle is laid out again
>   without it. The entry in the middle stays, whatever its kind.
> - An entry joined only to kinds that are left out is still drawn under **Everyone**, and is listed as
>   "Only joined to kinds you've left out".
> - Names under "Not joined to anyone" open the entry in the list, as they have no circle.

**Relationships** ([`relationships.md`](relationships.md)) are lines of words on each entry. The map
draws them: who is joined to whom, for one entry or the whole guide. That spec left a picture for
later and kept the records one needs.

Do **one numbered step per pull request**, in order. Each must leave `main` working: `npm test`,
`npm run typecheck` and `npx vite build` pass, and so do the browser tests the step names. Update
the README's **Using it** section as each step says. If the code no longer matches this spec, say so
in the pull request rather than redesigning. Conventions are in
[`.github/copilot-instructions.md`](../../.github/copilot-instructions.md).

## 1. Decisions

1. **It only draws.** Relationships are added and changed on entries, as now. Nothing new is stored,
   there is no migration, and the Worker doesn't change.
2. **Two sizes.** **One entry** puts it in the middle with the entries joined to it around it.
   **Everyone** draws the whole guide.
3. **The same guide always gives the same picture.** Positions come from the entries' ids and the
   relationships, never from chance or the clock. Renaming someone doesn't move anyone.
4. **No drawing library.** It is SVG with the layout in our own code. The view loads on demand, like
   the other large views.
5. **Every picture has the same facts as text.** The lines under the map say everything it shows,
   and are what a screen reader gets.
6. **No new colours.** Kinds of entry differ by shape and a word, not by colour alone.
7. **It works offline,** from the entries and relationships kept on the device.

## 2. The layout

Put it in `src/relationshipMap.ts`, as functions with no DOM, so they can be tested.

- Relationships between the same two entries are one line on the map, however many there are.
- **One entry:** the entry is in the centre. Those joined to it are on a circle around it, ordered
  by kind then id. With **Two steps**, entries joined to those are on an outer circle, each near the
  one it comes through. A circle grows so that names don't overlap.
- **Everyone:** split the entries into groups that are joined to each other. Lay each group out by
  itself: start each entry on a circle at an angle from a hash of its id, then run a fixed number of
  rounds (300) of pushing apart and pulling joined ones together. Place the groups in rows, largest
  first. Then nudge apart any names that still overlap.
- Entries joined to nobody aren't drawn. They are listed below: "Not joined to anyone (12)".
- Work it out again only when entries are added or removed or relationships change, not on each
  keystroke in an entry.
- A guide of 200 entries and 400 relationships is laid out in under 200 ms on a normal laptop. Over
  400 joined entries, **Everyone** says "There are too many entries to draw at once. Choose one to
  see who it's joined to."

## 3. In the app

**Story Guide** gets a **List** and **Map** switch, kept for the visit.

- **Map** opens on **Everyone**. Selecting an entry shows its circle, and **Everyone** goes back.
  From an entry, **See on the map** in its **Relationships** section opens its circle.
- An entry is its name in an outline: rounded for a character, square for a place, cut-cornered for
  a thing, plain with a line under it for a note. A series entry has a dashed outline, as its links
  have a dashed underline.
- With nothing selected, lines have no words. In one entry's circle, each line has its words, as
  that entry's card says them: "sister of". A line that stands for several says "sister of +2".
  Labels are cut to 24 characters, with the whole text in the lines below.
- **Open entry** goes to the selected entry in the list.
- Tick boxes for **Characters**, **Places**, **Things** and **Notes** leave a kind out.
- Drag to move the picture. **+**, **−** and **Fit** change its size, as do pinching and Ctrl/Cmd
  with the wheel. The wheel alone scrolls the page.
- By keyboard, each entry is a button in list order. Focusing one brings it into view.
- Under the map: the selected entry's lines, or for **Everyone** each joined entry with its lines.
- On a phone, only one entry's circle is drawn, chosen from a list. **Everyone** shows the lines.
- With **Reduce motion** on, nothing slides or zooms.
- No relationships yet: "Nobody is joined yet. Open an entry and choose **Add a relationship**."

**The series guide** has the same switch, with the series' entries and relationships. In a novel,
the map includes the series' and the novel's own.

Colours: names `--text`, outlines and lines `--rule`, the selected entry `--lamp`. Check every
theme, including a custom one.

## 4. Steps

### Step 1: One entry's circle

The switch, the circle, **Two steps**, the lines below, and moving around. **Map** opens on the
first character with a relationship. Unit tests for the layout: the same input in a different order,
no overlaps with 1, 12 and 60 joined entries, several relationships between two entries, and long
names. New `e2e/relationship-map.spec.ts`: open from an entry, go to another, by keyboard, at phone
width, and offline. README: extend **Story guide**.

### Step 2: Everyone, and the series guide

The whole guide, the kinds, entries joined to nobody, and the series guide. Unit tests: groups, the
time limit, and adding one unjoined entry moving nobody. Extend the browser test and the README's
**Series**.

## 5. Out of scope

- Moving entries by hand and keeping where they were put.
- Adding or changing relationships by drawing lines.
- A family tree by generation. Labels are the writer's own words, so Lantern can't know who is whose
  parent.
- Saving the map as a picture.
- Showing how relationships change through the story.

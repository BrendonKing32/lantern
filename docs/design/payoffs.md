# Plants and payoffs: implementation spec

> **Status: Built** in [PR #430](https://github.com/BrendonKing32/lantern/pull/430),
> [PR #439](https://github.com/BrendonKing32/lantern/pull/439) and
> [PR #442](https://github.com/BrendonKing32/lantern/pull/442), one for each step.
>
> Differences from the spec:
>
> - The card editor also has **Choose one from this novel**, and an item another card already plants
>   starts there as **Reminds**.
> - The API lists the items oldest first. **Payoffs** and the connector order them by where they first
>   come in the book.
> - `threadRows`' reading order was already a function of its own, `sceneColumns`, so nothing moved.
> - A planned card comes after its chapter's text, as for threads. An item planted on one and paid off
>   in that chapter's text is under **Paid off too soon**.
> - **Payoffs** names every scene, not only its chapter, because the name opens the card.
> - **What does the reader know by…** includes the scene picked. It starts at the last card of the
>   chapter open in **Write**, or of the nearest earlier chapter that has one.
> - `get_outline` also gives each item's group as its `status`, and the replies of `update_scene`,
>   `link_scene` and `move_scene` name a card's marks as they name its threads.

A **thread** follows a story line. This follows a single fact: a clue, a secret or a promise that one
scene plants and a later one pays off. Lantern lists the ones that are never paid off, or that are
paid off before they're planted. It uses the same parts as [`plot-threads.md`](plot-threads.md).

Do **one numbered step per pull request**, in order. Each must leave `main` working: `npm test`,
`npm run typecheck` and `npx vite build` pass, and so do the browser tests the step names. Update
[`docs/user-guide.md`](../user-guide.md) as each step says. If the code no longer matches this spec,
say so in the pull request rather than redesigning. Conventions are in
[`.github/copilot-instructions.md`](../../.github/copilot-instructions.md).

## 1. Decisions

1. **Kept on scene cards,** as threads are, so a mark follows its passage when the text moves.
2. **Three marks:** a card can **Plant** an item, **Remind** the reader of it, or **Pay it off**. One
   card can do only one of these for an item.
3. **Reading order decides.** What matters is what the reader has been told by then. A flashback
   counts where it is read.
4. **It reports and doesn't judge.** "Not paid off" may be what you want. **Leave open on purpose**
   takes an item out of the list of loose ends.
5. **It's another look at Scenes,** beside **By thread**, and not a new view.
6. **No chapter text, History or daily words are touched.**
7. **Limits:** 200 items a novel, 120 characters each, 2,000 for a note. Names are unique in a novel,
   ignoring case.

## 2. Storage and API

Take the next free migration number. Each new table goes in `TABLES` in `worker/backups.ts`, with its
`DELETE` in `exportDatabase` before the tables it points at.

```sql
-- Lantern: clues, secrets and promises, and the scene cards that plant, repeat or pay off each one. A later
-- migration that rebuilds scenes must copy scene_payoffs, or dropping the old table deletes its rows.
CREATE TABLE payoffs (
  id           TEXT PRIMARY KEY,
  project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  note         TEXT NOT NULL DEFAULT '',
  left_open    INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_payoffs_name ON payoffs(project_id, name COLLATE NOCASE);

CREATE TABLE scene_payoffs (
  scene_id  TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
  payoff_id TEXT NOT NULL REFERENCES payoffs(id) ON DELETE CASCADE,
  role      TEXT NOT NULL CHECK (role IN ('plant', 'remind', 'pay')),
  PRIMARY KEY (scene_id, payoff_id)
);
CREATE INDEX idx_scene_payoffs_payoff ON scene_payoffs(payoff_id);
```

Routes, limits, the guarded write of a card's marks and the ZIP follow threads exactly: `GET` and
`POST /api/projects/:id/payoffs`, `PATCH` and `DELETE /api/payoffs/:id`, and `payoffs: { id, role }[]`
on `SceneMeta` and `PATCH /api/scenes/:id`. There is no order to set: the list is in reading order.
Share the code with threads where it's the same rather than copying it.

## 3. Working them out

`shared/payoffs.ts` is pure, and uses the reading order `threadRows` uses. Move that order into a
function both call. Each item is in exactly one group, tested in this order:

| Group | When |
|---|---|
| **Paid off too soon** | A scene pays it off before any scene plants it |
| **Never planted** | Nothing plants it, and something reminds or pays |
| **Not paid off** | Planted, never paid off, and not left open |
| **Left open** | Planted, never paid off, and marked so |
| **Paid off** | Planted, then paid off |
| **Not in a scene yet** | No card carries it |

Cards that aren't in the text count, and are said to be **planned**. Cards in no chapter don't count
toward the order, so an item found only on them is under **Not in a scene yet**.

## 4. In the app

**On a card:** the editor gets **Plants and payoffs**, with a line for each item the card carries and
a choice of **Plants**, **Reminds** or **Pays off**, and **Add one** to name a new item. A saved card
says "Plants: the key. Pays off: Tom's lie".

**Payoffs,** a button at the top of **Scenes**, lists the groups above in that order, with empty ones
left out. Each item has its name, its note and its scenes:

"The key. Planted in The ferry, chapter 4. Reminded in chapter 9. Not paid off; 41,000 words to the
end."

- A scene's name opens its card. **Edit**, **Leave open on purpose** and **Delete** are beside each
  item. Deleting asks, and says how many cards carry it.
- **What does the reader know by…** picks a scene and lists the items planted by then, with the paid
  off ones apart. It starts at the chapter open in **Write**.
- Empty: "Nothing to pay off yet. Add a clue, a secret or a promise on the scene card that plants it."
- It works offline from the cards on the device. Changes need a connection.

## 5. Steps

### Step 1: Keep them and mark cards

Section 2 and the card editor. Worker tests as for threads, and a card with both threads and payoffs
saved at once. Guide: extend **Scenes**.

### Step 2: Payoffs

Sections 3 and 4. Unit tests for every group, two plants, a plant and a payoff in one chapter, planned
cards, and a chapter moved so that a payoff comes first. New `e2e/payoffs.spec.ts`, with the keyboard,
a phone width and offline. Guide: a part of **Scenes** beside **Threads across the book**.

### Step 3: Let the connector read them

`get_outline` gives the items and each card's marks. Reading only. Update
[`ai-connector.md`](../ai-connector.md) and [`mcp-tools.md`](mcp-tools.md).

## 6. Out of scope

- Who in the story knows what. Each character would need their own record in every scene.
- Claude finding plants and payoffs.
- Across a series.
- Turning a thread into one of these, or back.

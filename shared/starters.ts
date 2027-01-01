// Outline starters (docs/design/outline-starters.md): the acts, empty chapters and planned scene
// cards a new novel can start with. Data and plain functions only, for the Worker and the page.

export type BuiltInStarterId = "three-acts" | "journey" | "mystery";

/** What POST /api/projects takes as `starter`. */
export type Starter =
  | { kind: "built-in"; id: BuiltInStarterId }
  /** The shape of one of the writer's own novels. `lengthsOnly` leaves out what its cards said. */
  | { kind: "novel"; projectId: string; lengthsOnly?: boolean };

interface BuiltInStarter {
  id: BuiltInStarterId;
  name: string;
  /** Each act gets one empty chapter holding its cards, as [title, question] pairs. */
  acts: { title: string; cards: [title: string, question: string][] }[];
}

export const BUILT_IN_STARTERS: BuiltInStarter[] = [
  {
    id: "three-acts",
    name: "Three acts",
    acts: [
      {
        title: "Beginning",
        cards: [
          ["An ordinary day", "Who is this about, and what do they want before anything changes?"],
          ["Something happens", "What breaks the routine?"],
          ["No way back", "What do they decide, and why can't they undo it?"],
        ],
      },
      {
        title: "Middle",
        cards: [
          ["New ground", "What is different here, and who do they meet?"],
          ["A win, or a loss", "What do they learn at the halfway point that changes the aim?"],
          ["It gets worse", "What does each attempt cost?"],
          ["The lowest point", "What do they lose or give up?"],
        ],
      },
      {
        title: "End",
        cards: [
          ["One more try", "What do they know now that they didn't before?"],
          ["The reckoning", "What do they face, and what do they choose?"],
          ["Afterwards", "What is an ordinary day now?"],
        ],
      },
    ],
  },
  {
    id: "journey",
    name: "A journey",
    acts: [
      {
        title: "Leaving",
        cards: [
          ["Home", "What is missing here?"],
          ["The call", "Who or what asks them to go?"],
          ["Doubt", "Why do they hesitate?"],
          ["Setting out", "What do they leave behind?"],
        ],
      },
      {
        title: "Away",
        cards: [
          ["Friends and enemies", "Who can be trusted?"],
          ["The hardest place", "What do they most fear finding?"],
          ["What they find", "What was it worth?"],
        ],
      },
      {
        title: "Returning",
        cards: [
          ["The road back", "What follows them?"],
          ["The last test", "What have they become?"],
          ["Home again", "What do they bring, and who notices?"],
        ],
      },
    ],
  },
  {
    id: "mystery",
    name: "A mystery",
    acts: [
      {
        title: "The question",
        cards: [
          ["Before", "What does everyone believe is true?"],
          ["The crime, or the absence", "What is wrong, and who finds it?"],
          ["Taking it on", "Why does this person look into it?"],
        ],
      },
      {
        title: "The search",
        cards: [
          ["First answers", "Who had a reason?"],
          ["A false trail", "What looks true and isn't?"],
          ["A second blow", "What makes it urgent?"],
          ["The missed detail", "What was in plain sight?"],
        ],
      },
      {
        title: "The answer",
        cards: [
          ["Putting it together", "What changes when the pieces are moved?"],
          ["Face to face", "How is it proved, and at what risk?"],
          ["What it leaves", "Who is worse off for knowing?"],
        ],
      },
    ],
  },
];

/** Everything a starter makes, in book order. */
export interface NovelOutline {
  acts: string[];
  chapters: {
    title: string;
    /** Its act, as an index into `acts`; null for a chapter before the first act. */
    act: number | null;
    cards: { title: string; summary: string }[];
  }[];
}

/** The outline a built-in starter makes, or null for an id that isn't one. */
export function builtInOutline(id: unknown): NovelOutline | null {
  const starter = BUILT_IN_STARTERS.find((s) => s.id === id);
  if (!starter) return null;
  return {
    acts: starter.acts.map((act) => act.title),
    chapters: starter.acts.map((act, i) => ({
      title: `Chapter ${i + 1}`,
      act: i,
      cards: act.cards.map(([title, summary]) => ({ title, summary })),
    })),
  };
}

/** The longest novel whose shape can be copied. */
export const MAX_SHAPE_CHAPTERS = 500;
export const MAX_SHAPE_CARDS = 2000;

/** What a novel's shape is made from: its acts, and how long each passage of each chapter is. */
export interface NovelShape {
  title: string;
  acts: { id: string; title: string }[];
  /** Live chapters in book order. */
  chapters: {
    act_id: string | null;
    /** In order, each with what its scene card says, if it has one. */
    passages: { words: number; card: { title: string; pov: string } | null }[];
  }[];
}

/** One line of at most `max` characters, as long as a card's own fields can be. */
function oneLine(text: string, max: number): string {
  const line = text.replace(/[\s\p{Cc}]+/gu, " ").trim();
  // Never half of a character that takes two places, such as an emoji.
  return line.length <= max ? line : `${line.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, "")}…`;
}

/** A passage's length to the nearest 50 words. */
export function aboutWords(words: number): string {
  const rounded = Math.round(words / 50) * 50;
  return rounded ? `about ${rounded.toLocaleString("en-US")} words` : "fewer than 25 words";
}

/** "In The Salt Road: The ferry, about 1,850 words, Mara's point of view." */
function passageSummary(novel: string, { words, card }: NovelShape["chapters"][number]["passages"][number]): string {
  const title = oneLine(card?.title ?? "", 200);
  const pov = oneLine(card?.pov ?? "", 120);
  const said = [title, aboutWords(words), pov && `${pov}'s point of view`].filter(Boolean).join(", ");
  return `In ${oneLine(novel, 200)}: ${said}.`;
}

/**
 * The outline that copies a novel's shape and none of its story: its acts, a numbered chapter for
 * each of its chapters, and a numbered card for each passage with words in it.
 */
export function novelOutline({ title, acts, chapters }: NovelShape, lengthsOnly = false): NovelOutline {
  const actIndex = new Map(acts.map((act, i) => [act.id, i]));
  const copied = chapters.map(({ act_id, passages }, i) => ({
    title: `Chapter ${i + 1}`,
    act: (act_id === null ? undefined : actIndex.get(act_id)) ?? null,
    cards: passages.filter(({ words }) => words > 0).map((passage, n) => {
      const length = aboutWords(passage.words);
      return {
        title: `Scene ${n + 1}`,
        summary: lengthsOnly ? `${length[0].toUpperCase()}${length.slice(1)}.` : passageSummary(title, passage),
      };
    }),
  }));
  return {
    acts: acts.map((act) => act.title),
    // A new novel always has a chapter to write in, even from one whose chapters are all deleted.
    chapters: copied.length ? copied : [{ title: "Chapter 1", act: null, cards: [] }],
  };
}

const count = (n: number, one: string) => `${n.toLocaleString("en-US")} ${n === 1 ? one : `${one}s`}`;

/** What an outline will make, in a line: "3 acts, 3 chapters and 10 scene cards." */
export function outlineCounts({ acts, chapters }: NovelOutline): string {
  const cards = chapters.reduce((sum, chapter) => sum + chapter.cards.length, 0);
  const made = `${count(chapters.length, "chapter")} and ${count(cards, "scene card")}.`;
  return acts.length ? `${count(acts.length, "act")}, ${made}` : made;
}

/**
 * The same line for a novel's shape. The shelf knows only how many chapters a novel has; counting
 * its scenes would mean reading the whole book.
 */
export function shapeCounts(chapters: number): string {
  return `${count(Math.max(1, chapters), "chapter")} in the same acts, with a scene card for each scene.`;
}

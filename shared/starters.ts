// Outline starters (docs/design/outline-starters.md): the acts, empty chapters and planned scene
// cards a new novel can start with. Data and plain functions only, for the Worker and the page.

export type BuiltInStarterId = "three-acts" | "journey" | "mystery";

/** What POST /api/projects takes as `starter`. */
export type Starter = { kind: "built-in"; id: BuiltInStarterId };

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

const count = (n: number, one: string) => `${n.toLocaleString("en-US")} ${n === 1 ? one : `${one}s`}`;

/** What an outline will make, in a line: "3 acts, 3 chapters and 10 scene cards." */
export function outlineCounts({ acts, chapters }: NovelOutline): string {
  const cards = chapters.reduce((sum, chapter) => sum + chapter.cards.length, 0);
  return `${count(acts.length, "act")}, ${count(chapters.length, "chapter")} and ${count(cards, "scene card")}.`;
}

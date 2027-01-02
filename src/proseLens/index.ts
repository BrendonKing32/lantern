import { adverbs } from "./adverbs";
import { dialogue } from "./dialogue";
import { echoes } from "./echoes";
import { filterWords } from "./filterWords";
import { ownWords } from "./ownWords";
import { rhythm } from "./rhythm";
import type { Lens } from "./types";

/** Every lens, in menu order. Adding one here is all the menu, bar and marks need. */
export const LENSES: Lens[] = [filterWords, echoes, rhythm, adverbs, dialogue, ownWords];

export type LensId = Lens["id"];
export const lensById = (id: string | null): Lens | null => LENSES.find((l) => l.id === id) ?? null;

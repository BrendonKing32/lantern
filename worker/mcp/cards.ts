// Scene cards as the connector shows them, with their threads and payoffs by name.
import type { Payoff, PlotThread, SceneMeta } from "../../shared/types";
import type { Env } from "../env";
import { payoffsOf } from "../handlers/payoffs";
import { threadsOf } from "../handlers/threads";
import { cardPayoffs } from "./payoffs";
import { cardThreads } from "./threads";

/** What a novel's cards can carry, to name it on them. */
export interface CardItems {
  threads: readonly Pick<PlotThread, "id" | "name">[];
  payoffs: readonly Pick<Payoff, "id" | "name">[];
}
export const NO_ITEMS: CardItems = { threads: [], payoffs: [] };

export async function cardItems(env: Env, projectId: string): Promise<CardItems> {
  const [threads, payoffs] = await Promise.all([threadsOf(env, projectId), payoffsOf(env, projectId)]);
  return { threads, payoffs };
}

/** A card with its threads and payoffs named as get_outline names them. */
export function namedCard<C extends Pick<SceneMeta, "threads" | "payoffs">>({ threads, payoffs, ...card }: C, items: CardItems) {
  return { ...card, ...cardThreads(items.threads, threads), ...cardPayoffs(items.payoffs, payoffs) };
}

/** A scene card as the write tools show it. */
export function shownScene({ project_id: _p, created_at: _c, updated_at: _u, ...card }: SceneMeta, items: CardItems) {
  return namedCard(card, items);
}

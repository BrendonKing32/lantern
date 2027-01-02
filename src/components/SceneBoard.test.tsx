import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { pointerWithin } from "@dnd-kit/core";
import type { BibleEntry, ChapterMeta, SceneMeta, ScenePlaceholder } from "../../shared/types";
import { guideIndex } from "../../shared/wikilinks";
import { CardNamesLine } from "./SceneNames";
import { cardEdited, SceneBoard, sceneDragOrder, sceneDrop } from "./SceneBoard";
import { api, INVALID_RESPONSE } from "../api";

const chapter: ChapterMeta = {
  id: "c", project_id: "p", title: "Chapter one", synopsis: "", position: 0,
  word_count: 3, version: 1, updated_at: "", act_id: null, revision_status: "drafting",
};
const card: SceneMeta = {
  id: "s", project_id: "p", chapter_id: "c", title: "Planned scene", summary: "", pov: "", location: "", characters: "",
  status: "planned", position: 0, in_text: false, word_count: 0, excerpt: "", passage_index: null,
  unconfirmed: false, unlinked_at: null, merged_into: null, story_time: "", story_duration: "", story_kind: null, story_at: null, story_precision: null, story_minutes: null, threads: [], payoffs: [], created_at: "", updated_at: "",
};
const placeholder: ScenePlaceholder = { chapter_id: "c", passage_index: 0, words: 3, excerpt: "Some passage text" };
const render = (scenes: SceneMeta[], dismissed = false) => {
  vi.stubGlobal("localStorage", { getItem: () => dismissed ? "1" : null });
  return renderToStaticMarkup(<SceneBoard
    chapters={[chapter]} acts={[]} scenes={scenes} placeholders={[placeholder]} projectId="p" offline={false}
    onAdd={async () => null} onUpdate={async () => {}} onDelete={() => {}} onMove={() => {}} onMoveAcross={() => {}} onOpen={() => {}}
  />);
};
afterEach(() => vi.unstubAllGlobals());

describe("unsaved card edits", () => {
  const tagged = { ...card, threads: [{ id: "a", resolves: false }, { id: "b", resolves: true }] };
  const draft = {
    title: card.title, summary: "", pov: "", location: "", characters: "",
    story_time: "", story_duration: "", status: card.status, chapter_id: card.chapter_id,
  };

  it("counts a changed field or thread, and nothing put back as it was", () => {
    expect(cardEdited(tagged, draft)).toBe(false);
    expect(cardEdited(tagged, { ...draft, summary: "Tom leaves." })).toBe(true);
    expect(cardEdited(tagged, { ...draft, chapter_id: null })).toBe(true);
    expect(cardEdited(tagged, { ...draft, threads: [] })).toBe(true);
    expect(cardEdited(tagged, { ...draft, threads: [{ id: "a", resolves: true }, { id: "b", resolves: true }] })).toBe(true);
    expect(cardEdited(tagged, { ...draft, threads: [...tagged.threads].reverse() })).toBe(false);
    const marked = { ...card, payoffs: [{ id: "a", role: "plant" as const }, { id: "b", role: "pay" as const }] };
    expect(cardEdited(marked, draft)).toBe(false);
    expect(cardEdited(marked, { ...draft, payoffs: marked.payoffs.slice(1) })).toBe(true);
    expect(cardEdited(marked, { ...draft, payoffs: [{ id: "a", role: "remind" }, marked.payoffs[1]] })).toBe(true);
    expect(cardEdited(marked, { ...draft, payoffs: [...marked.payoffs].reverse() })).toBe(false);
  });
});

describe("names on a saved card", () => {
  const mara = { id: "m", project_id: "p", kind: "character", name: "Mara Hale", aliases: ["Mara"] } as unknown as BibleEntry;
  const guide = { entries: [mara], index: guideIndex([mara], []), loaded: true, onAdd: async () => {}, onShow: () => {} };
  const named = { ...card, pov: "Mara", location: "Harbour", story_time: "Day 3", characters: "mara hale, Tom," };

  it("makes a name with an entry a button, as typed, and leaves the rest as text", () => {
    const html = renderToStaticMarkup(<CardNamesLine scene={named} guide={guide} />);
    expect(html.replace(/<[^>]+>/g, "")).toBe("POV: Mara · Location: Harbour · Day 3 · Characters: mara hale, Tom");
    expect([...html.matchAll(/<button[^>]*>([^<]+)/g)].map((m) => m[1])).toEqual(["Mara", "mara hale"]);
  });

  it("says a character's age after their name when the card is dated", () => {
    const aged = { ...guide, index: guideIndex([{ ...mara, born: "34 on Day 1" }], []) };
    const html = (story_at: number | null) => renderToStaticMarkup(
      <CardNamesLine scene={{ ...named, location: "Mara", story_kind: story_at === null ? null : "day", story_at }} guide={aged} />).replace(/<[^>]+>/g, "");
    expect(html(399 * 1440)).toBe("POV: Mara (35 or 36) · Location: Mara · Day 3 · Characters: mara hale (35 or 36), Tom");
    expect(html(null)).not.toContain("(");
  });

  it("shows plain names without a guide, and nothing on an empty card", () => {
    expect(renderToStaticMarkup(<CardNamesLine scene={named} />)).not.toContain("<button");
    expect(renderToStaticMarkup(<CardNamesLine scene={card} guide={guide} />)).toBe("");
  });
});

describe("scene pairing banner", () => {
  it("does not show for planned cards and placeholders alone", () => {
    const html = render([card]);
    expect(html).not.toContain("Check how your scene cards line up with the text.");
    expect(html).toContain("This is…");
  });

  it("quietly marks both cards involved in a timeline clash", () => {
    const timed = { ...card, pov: "Mara", location: "Harbour", story_time: "Day 3" };
    const html = render([timed, { ...timed, id: "other", title: "Signal", location: "Lighthouse" }]);
    expect(html).toContain("Clashes with Signal");
    expect(html).toContain("Clashes with Planned scene");
    expect(render([timed])).not.toContain("Clashes with");
  });

  describe("scene dragging", () => {
    it("only reorders an in-text card over another card in its own group", () => {
      const first = { ...card, id: "first", in_text: true, passage_index: 0 };
      const second = { ...card, id: "second", position: 1 };
      expect(sceneDragOrder([first, second], "first", "second")).toEqual(["second", "first"]);
      expect(sceneDragOrder([first, second], "first", null)).toBeNull();
      expect(sceneDragOrder([first, second], "first", "other-chapter")).toBeNull();
      expect(sceneDragOrder([first, second], "second", "first")).toBeNull();
    });

    it("does not snap an outside drop back to a source card", () => {
      const rect = { left: 0, right: 100, top: 0, bottom: 100, width: 100, height: 100 };
      const container = { id: "source", data: { current: {} }, disabled: false, node: { current: null }, rect: { current: rect } };
      const args = { pointerCoordinates: { x: 200, y: 200 }, droppableRects: new Map([["source", rect]]), droppableContainers: [container] };
      expect(pointerWithin(args as unknown as Parameters<typeof pointerWithin>[0])).toEqual([]);
    });

    it("resolves chapter, placeholder, planned card and Unassigned targets", () => {
      const source = { ...card, id: "source", in_text: true, passage_index: 0 };
      const planned = { ...card, id: "planned", chapter_id: "d", position: 0 };
      const destination = { ...card, id: "dest", chapter_id: "d", position: 1, in_text: true, passage_index: 2 };
      const gap = { ...placeholder, chapter_id: "d", passage_index: 1 };
      const scenes = [source, planned, destination];
      const drop = (id: string) => sceneDrop(scenes, [gap], ["c", "d", "empty"], "source", id);
      expect(drop("scene-group:")).toEqual({ kind: "unassigned" });
      expect(drop("scene-group:empty")).toMatchObject({ kind: "across", chapterId: "empty", beforePassageIndex: null });
      expect(drop("scene-group:d")).toMatchObject({ kind: "across", beforePassageIndex: null });
      expect(drop("scene-placeholder:d:1")).toMatchObject({ kind: "across", beforePassageIndex: 1 });
      expect(drop("planned")).toMatchObject({ kind: "across", beforePassageIndex: 1 });
      expect(drop("dest")).toMatchObject({ kind: "across", beforePassageIndex: 2 });
      expect(sceneDrop(scenes, [gap], ["c", "d"], "planned", "source")).toBeNull();
      expect(drop("outside")).toBeNull();
    });
  });

  it("shows chapters with unconfirmed cards until dismissed or confirmed", () => {
    const unconfirmed = { ...card, in_text: true, unconfirmed: true, passage_index: 0 };
    const html = render([unconfirmed]);
    expect(html).toContain("Check how your scene cards line up with the text.");
    expect(html).toContain("Chapter one");
    expect(render([unconfirmed], true)).not.toContain("Check how your scene cards line up with the text.");
    expect(render([{ ...unconfirmed, unconfirmed: false }])).not.toContain("Check how your scene cards line up with the text.");
  });

  describe("move API validation", () => {
    it("sends passage index and versions and rejects malformed responses", async () => {
      const fetch = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({
        from: { version: 3, word_count: 2 }, to: { version: 4, word_count: 5 },
        scene: card, from_passage_index: 1,
      }))).mockResolvedValueOnce(new Response(JSON.stringify({
        from: { version: 3, word_count: 2 }, to: { version: 4, word_count: 5 }, scene: card, from_passage_index: -1,
      })));
      vi.stubGlobal("fetch", fetch);
      await expect(api.moveScene("s", "d", 0, { from: 2, to: 3 }, "c")).resolves.toMatchObject({ from_passage_index: 1 });
      expect(fetch.mock.calls[0][0]).toBe("/api/scenes/s/move");
      expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ toChapterId: "d", beforePassageIndex: 0, baseVersions: { from: 2, to: 3 }, expectedFromChapterId: "c" });
      await expect(api.moveScene("s", "d", null, { from: 2, to: 3 })).rejects.toMatchObject({ data: { code: INVALID_RESPONSE } });
    });
  });
});

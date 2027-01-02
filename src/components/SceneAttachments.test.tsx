import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Attachment, ChapterMeta, SceneMeta } from "../../shared/types";
import { SceneBoard } from "./SceneBoard";
import { Corkboard } from "./Corkboard";
import { TimelineView } from "./TimelineView";
import { attachmentCounts } from "../attachments";

const chapter: ChapterMeta = {
  id: "c", project_id: "p", title: "Chapter one", synopsis: "", position: 0,
  word_count: 3, version: 1, updated_at: "", act_id: null, revision_status: "drafting",
};
const card = (id: string, over: Partial<SceneMeta> = {}): SceneMeta => ({
  id, project_id: "p", chapter_id: "c", title: `Card ${id}`, summary: "", pov: "Mara", location: "Harbour", characters: "",
  status: "drafted", position: 0, in_text: true, word_count: 2, excerpt: "", passage_index: 0,
  unconfirmed: false, unlinked_at: null, merged_into: null, story_time: "Day 1", story_duration: "", story_kind: "day",
  story_at: 0, story_precision: "day", story_minutes: null, threads: [], payoffs: [], created_at: "", updated_at: "", ...over,
});
const attachment = (id: string, sceneId: string, over: Partial<Attachment> = {}): Attachment => ({
  id, project_id: "p", entry_id: null, scene_id: sceneId, name: `${id}.jpg`, caption: "", kind: "image",
  content_type: "image/jpeg", bytes: 10, width: 1, height: 1, has_thumb: true, position: 0,
  created_at: "", updated_at: "", ...over,
});
const scenes = [card("pics"), card("docs", { position: 1, passage_index: 1 }), card("none", { position: 2, passage_index: 2 })];
const files = [
  attachment("pdf-first", "pics", { kind: "pdf", content_type: "application/pdf", position: 0, has_thumb: false }),
  attachment("img", "pics", { position: 1 }),
  attachment("later", "pics", { position: 2 }),
  attachment("deed", "docs", { kind: "pdf", content_type: "application/pdf", has_thumb: false }),
];
afterEach(() => vi.unstubAllGlobals());

describe("attachments on scene cards", () => {
  it("shows the first image's thumbnail, a count for PDF-only cards and nothing otherwise", () => {
    vi.stubGlobal("localStorage", { getItem: () => null });
    const html = renderToStaticMarkup(<SceneBoard
      chapters={[chapter]} acts={[]} scenes={scenes} placeholders={[]} projectId="p" offline={false}
      attachments={files} onAttachments={() => {}}
      onAdd={async () => null} onUpdate={async () => {}} onDelete={() => {}} onMove={() => {}} onMoveAcross={() => {}} onOpen={() => {}}
    />);
    expect(html).toContain('class="scene-thumb"');
    expect(html.match(/<img /g)).toHaveLength(1);
    expect(html).toContain('src="/api/attachments/img/thumb" alt=""');
    expect(html).toContain('aria-label="1 attachment"');
    expect(html).not.toContain('aria-label="3 attachments"');
  });

  it("shows only counts on the corkboard and the timeline", () => {
    const counts = attachmentCounts(files);
    const board = renderToStaticMarkup(<Corkboard
      chapters={[chapter]} acts={[]} scenes={scenes} wordsFor={() => 3} selectedId={undefined}
      onOpen={() => {}} onReorder={() => {}} onSynopsis={() => {}} onAdd={() => {}} onStatus={() => {}} attachmentCounts={counts}
    />);
    expect(board).toContain('aria-label="3 attachments"');
    expect(board).toContain('aria-label="1 attachment"');
    expect(board).not.toContain("<img");
    const timeline = renderToStaticMarkup(<TimelineView scenes={scenes} chapters={[chapter]} offline={false}
      onCard={() => {}} onOpen={() => {}} onOpenScenes={() => {}} attachmentCounts={counts} />);
    expect(timeline).toContain('aria-label="3 attachments"');
    expect(timeline).not.toContain("<img");
  });
});

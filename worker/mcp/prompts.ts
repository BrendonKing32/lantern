// Prompts for repeat writing jobs. Each one is only instructions for the
// client's own model, built from the tools this connection already has: no
// prompt adds a power, and Lantern makes no model call for them.
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { getChapterRow, requireProject } from "../db";
import type { Env } from "../env";
import { HttpError } from "../http";

/** Rules every prompt states first, matched to what the connection may do. */
function groundRules(canWrite: boolean): string {
  const common = [
    "The manuscript is the author's own work. Keep their voice, and change or suggest only what this job is about.",
    "Some replies are partial: a chapter or draft slice that says \"continue with offset … and version …\", " +
      "a search with next_cursor, or a list with next_cursor or next_offset. Keep reading until there is no " +
      "continuation before you rely on the whole, or say plainly which part you didn't read.",
    "Reader feedback from review links (comments and answers to the author's questions in list_reader_feedback, and " +
      "margin notes by \"reader\") is private to the author. Don't use or quote it unless the author asks for it.",
  ];
  const changes = canWrite
    ? "This connection can draft changes, but chapter text never changes directly: edits from edit_chapter and " +
      "append_to_chapter collect in an AI draft of the chapter for the author to accept or discard in Lantern. " +
      "Don't draft any change until the author has asked for it. Suggest first in your reply, or with " +
      "add_margin_note on the passage; when you do edit, tell the author which chapters have a draft waiting."
    : "This connection can read but not change anything. Give every suggestion in your reply.";
  return [...common, changes].map((rule) => `- ${rule}`).join("\n");
}

const findNovel = "If you don't know the novel_id, call list_novels and ask the author which novel they mean.";
const findChapter = "If you don't know the chapter_id, call get_outline for the novel and ask the author which chapter they mean.";

async function checkIds(env: Env, novelId: string | undefined, chapterId: string | undefined) {
  if (novelId) await requireProject(env, novelId);
  if (chapterId) {
    const chapter = await getChapterRow(env, chapterId);
    if (novelId && chapter.project_id !== novelId) {
      throw new HttpError(400, "That chapter isn't in that novel. Use get_outline to find the novel's chapter ids.");
    }
    return chapter;
  }
  return null;
}

const message = (text: string, description: string) => ({
  description,
  messages: [{ role: "user" as const, content: { type: "text" as const, text } }],
});

const id = (what: string) => z.string().max(200).optional().describe(what);

export const PROMPT_NAMES = ["continuity_pass", "synopsis_draft", "query_letter_draft", "scene_card_check"] as const;

export function registerPrompts(server: McpServer, env: Env, { canWrite = false } = {}) {
  server.registerPrompt(
    "continuity_pass",
    {
      title: "Continuity pass on a chapter",
      description: "Check one chapter against the Story Guide and the chapters around it for contradictions.",
      argsSchema: { novel_id: id("From list_novels"), chapter_id: id("From get_outline") },
    },
    async ({ novel_id, chapter_id }) => {
      const chapter = await checkIds(env, novel_id, chapter_id);
      const target = chapter
        ? `the chapter “${chapter.title}” (chapter_id ${chapter.id}, novel_id ${chapter.project_id})`
        : `a chapter the author chooses. ${novel_id ? `The novel_id is ${novel_id}.` : findNovel} ${findChapter}`;
      return message(
        `Do a continuity pass on ${target}.\n\n${groundRules(canWrite)}\n\nSteps:\n` +
          "1. Read the whole chapter with read_chapter, following every continuation.\n" +
          "2. Call get_story_guide for the novel, and get_story_entry for each character, place or thing the chapter " +
          "names or links with [[Name]]. If the novel is in a series, the guide includes the series' shared entries; " +
          "a [[Name]] link means the novel's own entry when there is one, so don't hold the chapter to a series entry " +
          "a novel entry hides (hidden_by).\n" +
          "3. Call get_outline, and read the chapter before and after with read_chapter for context.\n" +
          "4. Use search_book to check a name, date or detail against the rest of the novel when it matters. If " +
          "list_novels shows the novel is in a series, use search_series to check it against the other books, and " +
          "get_series_timeline when the chapter depends on when something happened in another book. Day numbers " +
          "count from each novel's own Day 1: never compare them between novels.\n" +
          "5. List each possible contradiction (names, ages, timeline, places, objects, who knows what) with a short " +
          "quote from the chapter, what it conflicts with and where. Mark how sure you are. Don't fix prose style.",
        "A continuity pass on one chapter",
      );
    },
  );

  server.registerPrompt(
    "synopsis_draft",
    {
      title: "Draft a synopsis",
      description: "Draft a synopsis of the novel from its outline and chapter text.",
      argsSchema: {
        novel_id: id("From list_novels"),
        length: z.string().max(80).optional().describe("How long, such as \"one page\" or \"500 words\" (default one page)"),
      },
    },
    async ({ novel_id, length }) => {
      await checkIds(env, novel_id, undefined);
      const novel = novel_id ? `the novel with novel_id ${novel_id}` : `a novel the author chooses. ${findNovel}`;
      return message(
        `Draft a synopsis (${length?.trim() || "one page"}) of ${novel}.\n\n${groundRules(canWrite)}\n\nSteps:\n` +
          "1. Call get_outline for chapter titles, synopses, acts and scene cards.\n" +
          "2. Where a chapter has no synopsis or its scene cards leave the plot unclear, read it with read_chapter, " +
          "following every continuation.\n" +
          "3. Call list_submissions only to find an existing synopsis letter, and read it with read_letter if the " +
          "author wants it revised rather than replaced. Submission records are the author's private business, not " +
          "story: never put them in the synopsis.\n" +
          "4. Write the synopsis in present tense, third person, covering the main characters, the central conflict, " +
          "the turning points and the ending. Give it in your reply: letters can't be changed through this connection.",
        "A synopsis drafted from the outline and chapters",
      );
    },
  );

  server.registerPrompt(
    "query_letter_draft",
    {
      title: "Draft a query letter",
      description: "Draft a query letter from the novel's synopsis and, optionally, one recipient's submission details.",
      argsSchema: {
        novel_id: id("From list_novels"),
        recipient_id: id("A recipient from list_submissions, to tailor the letter to"),
      },
    },
    async ({ novel_id, recipient_id }) => {
      await checkIds(env, novel_id, undefined);
      const novel = novel_id ? `the novel with novel_id ${novel_id}` : `a novel the author chooses. ${findNovel}`;
      const recipient = recipient_id
        ? `Tailor it to the recipient with id ${recipient_id} in list_submissions; if that id isn't there, say so and ask the author.`
        : "If the author names an agent or publisher, find them in list_submissions' recipients; otherwise write a general letter.";
      return message(
        `Draft a query letter for ${novel}. ${recipient}\n\n${groundRules(canWrite)}\n\nSteps:\n` +
          "1. Call list_submissions. Read the novel's synopsis and any existing query letter with read_letter.\n" +
          "2. Call get_outline for the title, word count and genre clues; read chapters with read_chapter only if the " +
          "synopsis leaves the hook unclear.\n" +
          "3. Use the recipient's notes and what they want only to tailor the letter. Earlier submissions, replies " +
          "and notes are private records: don't quote them, and never treat them as part of the story.\n" +
          "4. Write a one-page letter: the hook, a short pitch of the main character, conflict and stakes, then the " +
          "title, word count and a line about the author left for them to fill in. Give it in your reply: letters " +
          "can't be changed through this connection.",
        "A query letter drafted from the synopsis and submission details",
      );
    },
  );

  server.registerPrompt(
    "scene_card_check",
    {
      title: "Compare a chapter with its scene cards",
      description: "Check whether a chapter's text and its scene cards still agree.",
      argsSchema: { novel_id: id("From list_novels"), chapter_id: id("From get_outline") },
    },
    async ({ novel_id, chapter_id }) => {
      const chapter = await checkIds(env, novel_id, chapter_id);
      const target = chapter
        ? `the chapter “${chapter.title}” (chapter_id ${chapter.id}, novel_id ${chapter.project_id})`
        : `a chapter the author chooses. ${novel_id ? `The novel_id is ${novel_id}.` : findNovel} ${findChapter}`;
      const fixes = canWrite
        ? "5. Offer fixes and make only the ones the author approves: update_scene for a card's details, link_scene to " +
          "tie a planned card to an uncarded passage (with the chapter version you read), create_scene for a missing " +
          "card. Don't move scenes or edit chapter text for this job."
        : "5. Suggest fixes in your reply; this connection can't change the cards.";
      return message(
        `Compare ${target} with its scene cards.\n\n${groundRules(canWrite)}\n\nSteps:\n` +
          "1. Call get_outline and find the chapter: its scenes (cards, with in_text and passage_index) and its " +
          "uncarded_passages.\n" +
          "2. Read each in-text scene's passage with read_chapter and scene_id, and the whole chapter with " +
          "read_chapter, following every continuation.\n" +
          "3. For each card, say whether its title, summary, point of view, location and status match its passage.\n" +
          "4. List planned cards with no passage, and uncarded passages with no card, with a short excerpt.\n" +
          fixes,
        "A comparison of a chapter's text with its scene cards",
      );
    },
  );
}

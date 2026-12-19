import { expect, test, type APIRequestContext } from "@playwright/test";
import { connectClient } from "./connector";
import { API, historyTexts, newChapter, openChapter, saveState, serverChapter, typeAtEnd } from "./lantern";

const TEXT = "Mara walked to the harbour. The boats were gone.";

test("accepts an AI draft into the chapter and keeps the old text in History", async ({ page, request }) => {
  const chapter = await newChapter(request, TEXT);
  const call = await connectClient();
  await call("edit_chapter", {
    chapter_id: chapter.chapterId,
    base_version: 1,
    edits: [{ old_text: "harbour", new_text: "old harbour" }],
  });
  // A connector edit never touches the chapter itself.
  expect((await serverChapter(request, chapter.chapterId)).content).toBe(TEXT);

  const editor = await openChapter(page, chapter);
  await expect(page.getByText("AI draft", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Review draft" }).click();
  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "Accept draft" }).click();

  await expect(editor).toContainText("Mara walked to the old harbour.");
  await expect(saveState(page)).toHaveText("Saved");
  expect((await serverChapter(request, chapter.chapterId)).content).toBe("Mara walked to the old harbour. The boats were gone.");
  expect(await historyTexts(request, chapter.chapterId)).toContain(TEXT);
});

test("discards an AI draft and leaves the chapter as it was", async ({ page, request }) => {
  const chapter = await newChapter(request, TEXT);
  const call = await connectClient();
  await call("edit_chapter", {
    chapter_id: chapter.chapterId,
    base_version: 1,
    edits: [{ old_text: "The boats were gone.", new_text: "" }],
  });

  const editor = await openChapter(page, chapter);
  await page.getByRole("button", { name: "Review draft" }).click();
  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "Discard draft" }).click();

  await expect(page.getByRole("button", { name: "Review draft" })).toHaveCount(0);
  await expect(editor).toContainText(TEXT);
  expect((await serverChapter(request, chapter.chapterId)).content).toBe(TEXT);
  await page.reload();
  await expect(saveState(page)).toHaveText("Saved");
  await expect(page.getByRole("button", { name: "Review draft" })).toHaveCount(0);
});

test("highlights the added, removed and changed lines of an AI draft", async ({ page, request }) => {
  const chapter = await newChapter(request, "The fog came in.\n\nMara walked to the harbour.\n\nThe boats were gone.\n");
  const call = await connectClient();
  await call("edit_chapter", {
    chapter_id: chapter.chapterId,
    base_version: 1,
    edits: [
      { old_text: "harbour", new_text: "old harbour" },
      { old_text: "The boats were gone.\n", new_text: "Gulls circled overhead.\n" },
    ],
  });

  await openChapter(page, chapter);
  await page.getByRole("button", { name: "Review draft" }).click();
  const comparison = page.getByRole("region", { name: "Changes from your chapter to the AI draft" });
  await expect(comparison.getByText("1 changed · 1 added · 1 removed lines")).toBeVisible();
  await expect(comparison.locator(".history-diff-context").first()).toHaveText("The fog came in.");
  await expect(comparison.locator("ins")).toHaveText("old ");
  await expect(comparison.locator(".history-diff-removed:not(.is-changed)")).toContainText("The boats were gone.");
  await expect(comparison.locator(".history-diff-added:not(.is-changed)")).toContainText("Gulls circled overhead.");
});

test("keeps the original AI comparison after hand edits and reload, and reviews what still fits", async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const chapter = await newChapter(request, TEXT);
  const call = await connectClient();
  await call("edit_chapter", {
    chapter_id: chapter.chapterId,
    base_version: 1,
    edits: [
      { old_text: "harbour", new_text: "old harbour" },
      { old_text: "boats were gone", new_text: "boats had returned" },
    ],
  });

  const editor = await openChapter(page, chapter);
  await page.getByRole("button", { name: "Review draft" }).click();
  await page.getByRole("button", { name: "Side by side" }).click();
  await expect(page.getByRole("button", { name: "Original AI changes" })).toHaveAttribute("aria-pressed", "true");
  const comparison = page.getByRole("region", { name: "Changes from your chapter to the AI draft" });
  await expect(comparison.locator("ins").first()).toContainText("old ");

  await editor.click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.insertText("Mara walked to the pier. The boats were gone.");
  await expect(saveState(page)).toHaveText("Saved");
  await expect(comparison.locator("ins").first()).toContainText("old ");
  await expect(page.getByText("No longer in the chapter")).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Review draft" }).click();
  await page.getByRole("button", { name: "Original AI changes" }).click();
  await expect(comparison.locator("ins").first()).toContainText("old ");
  await page.getByRole("button", { name: "Review edits that fit" }).click();
  await expect(comparison).toContainText("boats");
  await expect(comparison).not.toContainText("old harbour");
  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "Accept 1 of 2 edits" }).click();
  await expect(editor).toContainText("Mara walked to the pier. The boats had returned.");
  expect((await serverChapter(request, chapter.chapterId)).content).toBe("Mara walked to the pier. The boats had returned.");
});

test("shows an AI draft side by side with the chapter, which stays editable", async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const chapter = await newChapter(request, TEXT);
  const call = await connectClient();
  await call("edit_chapter", {
    chapter_id: chapter.chapterId,
    base_version: 1,
    edits: [{ old_text: "harbour", new_text: "old harbour" }],
  });

  const editor = await openChapter(page, chapter);
  await page.getByRole("button", { name: "Review draft" }).click();
  await page.getByRole("button", { name: "Side by side" }).click();
  await page.getByRole("button", { name: "Read draft" }).click();

  const draft = page.getByRole("complementary", { name: /^AI draft of / });
  await expect(draft.locator(".history-text")).toHaveText("Mara walked to the old harbour. The boats were gone.");
  const [mine, theirs] = [await editor.boundingBox(), await draft.boundingBox()];
  expect(mine && theirs && mine.x + mine.width <= theirs.x).toBe(true);

  // The chapter is the same editor, still yours to write in.
  await editor.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(" Rain.");
  await expect(editor).toContainText("The boats were gone. Rain.");
  await expect(saveState(page)).toHaveText("Saved");
  await page.screenshot({ path: "test-results/draft-side-by-side.png" });

  // The choice is kept: the draft opens side by side next time.
  await page.reload();
  await page.getByRole("button", { name: "Review draft" }).click();
  await expect(page.getByRole("button", { name: "Back to tray" })).toBeVisible();
  await page.getByRole("button", { name: "Back to tray" }).click();
  await expect(page.getByRole("button", { name: "Side by side" })).toBeVisible();
});

/** The novel's words written over all its days, as its analytics count them. */
async function wordsWritten(request: APIRequestContext, projectId: string): Promise<number> {
  return (await (await request.get(`${API}/api/projects/${projectId}/analytics?range=all`)).json()).period_words;
}

test("asks which version to keep when you type while an AI draft goes in, and adds none of its words to today's", async ({ page, request }) => {
  const chapter = await newChapter(request, TEXT);
  const call = await connectClient();
  await call("edit_chapter", {
    chapter_id: chapter.chapterId,
    base_version: 1,
    edits: [{ old_text: "harbour", new_text: "old harbour" }],
  });
  const before = await wordsWritten(request, chapter.projectId);

  const editor = await openChapter(page, chapter);
  await page.getByRole("button", { name: "Review draft" }).click();
  // Hold the accept on its way to the server, so there is time to type while it is in flight.
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  let sent!: () => void;
  const arrived = new Promise<void>((resolve) => { sent = resolve; });
  await page.route("**/api/chapters/*/claude-draft/accept", async (route) => {
    sent();
    await held;
    await route.continue();
  });
  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "Accept draft" }).click();
  await arrived;
  await typeAtEnd(page, " Rain.");
  release();

  const notice = page.getByRole("alert").filter({ hasText: "This chapter was saved somewhere else" });
  await expect(notice).toContainText("The other version has 10 words.");
  await expect(notice.getByRole("button", { name: "Keep what's on this screen" })).toBeVisible();
  await expect(notice.getByRole("button", { name: "Switch to the other version" })).toBeVisible();
  // The typing is still on screen, and the draft is in the chapter on the server.
  await expect(editor).toContainText("Mara walked to the harbour. The boats were gone. Rain.");
  expect((await serverChapter(request, chapter.chapterId)).content).toBe("Mara walked to the old harbour. The boats were gone.");
  expect(await historyTexts(request, chapter.chapterId)).toContain(TEXT);
  expect(await wordsWritten(request, chapter.projectId)).toBe(before);

  await notice.getByRole("button", { name: "Switch to the other version" }).click();
  await expect(notice).toHaveCount(0);
  await expect(editor).toContainText("Mara walked to the old harbour. The boats were gone.");
  await expect(saveState(page)).toHaveText("Saved");
});

test("adds none of an accepted AI draft's words to today's", async ({ page, request }) => {
  const chapter = await newChapter(request, TEXT);
  const call = await connectClient();
  await call("edit_chapter", {
    chapter_id: chapter.chapterId,
    base_version: 1,
    edits: [{ old_text: "The boats were gone.", new_text: "The boats were gone, every one of them, out past the breakwater." }],
  });
  const before = await wordsWritten(request, chapter.projectId);

  const editor = await openChapter(page, chapter);
  await page.getByRole("button", { name: "Review draft" }).click();
  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "Accept draft" }).click();

  await expect(editor).toContainText("out past the breakwater.");
  await expect(saveState(page)).toHaveText("Saved");
  await expect(page.getByText(/this session/)).toHaveCount(0);
  expect(await wordsWritten(request, chapter.projectId)).toBe(before);
});

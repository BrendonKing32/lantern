import { expect, test } from "@playwright/test";
import { connectClient } from "./connector";
import { historyTexts, newChapter, openChapter, saveState, serverChapter } from "./lantern";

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

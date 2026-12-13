import { expect, test } from "@playwright/test";
import { API, newChapter, openChapter } from "./lantern";

test("a reader comments on a passage through a review link and the writer sees it", async ({ browser, page, request }) => {
  const chapter = await newChapter(request, "Mara walked to the harbour.\n\nThe boats were gone.");
  const link = await (await request.post(`${API}/api/projects/${chapter.projectId}/shares`, {
    data: { label: "First readers", trackProgress: false },
  })).json();

  // The reader: a different browser with no sign-in, only the link.
  const reader = await (await browser.newContext()).newPage();
  await reader.goto(`/share/${link.token}`);
  const manuscript = reader.locator(".public-manuscript pre");
  await expect(manuscript).toContainText("The boats were gone.");
  await manuscript.evaluate((pre, quote) => {
    const node = pre.firstChild!;
    const start = node.textContent!.indexOf(quote);
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, start + quote.length);
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
  }, "The boats were gone.");
  await reader.getByRole("button", { name: "Comment on this passage" }).click();
  const form = reader.locator(".public-passage-form");
  await expect(form.locator("blockquote")).toHaveText("The boats were gone.");
  await form.getByLabel("Your name (optional)").fill("Sam");
  await form.getByLabel("Comment").fill("Where did they go?");
  await form.getByRole("button", { name: "Send privately" }).click();
  await expect(form).toHaveCount(0);

  // The writer sees it in the chapter, as a reader's note on that passage.
  await openChapter(page, chapter);
  const highlight = page.locator(".cm-note-highlight.cm-note-reader");
  await expect(highlight).toHaveText("The boats were gone.");
  await page.locator(".cm-note-marker.cm-note-reader").click();
  const notes = page.getByRole("complementary", { name: "Notes for Chapter 1" });
  await expect(notes).toContainText("Sam");
  await expect(notes).toContainText("Where did they go?");
});

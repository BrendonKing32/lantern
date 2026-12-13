import { expect, test } from "@playwright/test";
import { API, newChapter, openChapter } from "./lantern";

test("labels the open chapter's scenes from that chapter alone and opens a card from its label", async ({ page, request }) => {
  const chapter = await newChapter(request);
  const card = await (await request.post(`${API}/api/projects/${chapter.projectId}/scenes`, {
    data: { chapterId: chapter.chapterId },
  })).json();
  await request.patch(`${API}/api/scenes/${card.id}`, { data: { title: "The storm", summary: "Rain on the lamp." } });
  const saved = await request.put(`${API}/api/chapters/${chapter.chapterId}`, {
    data: { content: "The storm breaks over the harbour.\n\n***\n\nMorning, and the boats are gone.", baseVersion: 0 },
  });
  expect(saved.ok()).toBe(true);
  // Tie the card to the first passage, as Link does in Scenes; the second has no card.
  const linked = await request.patch(`${API}/api/scenes/${card.id}`, { data: { link: { passage_index: 0 } } });
  expect(linked.ok()).toBe(true);

  const paths: string[] = [];
  page.on("request", (r) => {
    const url = new URL(r.url());
    if (url.pathname.startsWith("/api/")) paths.push(`${r.method()} ${url.pathname}`);
  });
  await openChapter(page, chapter);

  const labels = page.locator(".cm-scene-label");
  await expect(labels).toHaveText(["The storm", "Scene 2 · no card"]);
  expect(paths).toContain(`GET /api/chapters/${chapter.chapterId}/scene-labels`);
  expect(paths).not.toContain(`GET /api/projects/${chapter.projectId}/scenes`);

  await labels.getByText("The storm").click();
  const peek = page.getByRole("complementary", { name: "Scene: The storm" });
  await expect(peek).toBeVisible();
  await expect(peek.getByText("Rain on the lamp.")).toBeVisible();
});

// Helpers for the browser tests that run against the real Worker (scripts/e2e-api.mjs).
import { randomUUID } from "node:crypto";
import { expect, type APIRequestContext, type Page } from "@playwright/test";

// playwright.sw.config.ts points the tests at its own Worker.
export const API = process.env.LANTERN_E2E_API ?? "http://127.0.0.1:8788";

export interface Chapter {
  projectId: string;
  chapterId: string;
}

/**
 * A short token no other test will make, even in another worker at the same moment. The tests share
 * one Worker and one shelf, so a title built from `Date.now()` can match another test's novel.
 */
export const unique = () => randomUUID().slice(0, 8);

/** A new novel with one chapter, optionally holding `text`, made through the API. */
export async function newChapter(request: APIRequestContext, text = ""): Promise<Chapter> {
  const project = await (await request.post(`${API}/api/projects`, { data: { title: `Test novel ${unique()}` } })).json();
  const detail = await (await request.get(`${API}/api/projects/${project.id}`)).json();
  const chapterId: string = detail.chapters[0].id;
  if (text) {
    const saved = await request.put(`${API}/api/chapters/${chapterId}`, { data: { content: text, baseVersion: 0 } });
    expect(saved.ok()).toBe(true);
  }
  return { projectId: project.id, chapterId };
}

/** The chapter as the server has it. */
export async function serverChapter(request: APIRequestContext, chapterId: string): Promise<{ content: string; version: number }> {
  return (await request.get(`${API}/api/chapters/${chapterId}`)).json();
}

/** Open a chapter for writing and wait until it has loaded. */
export async function openChapter(page: Page, { projectId, chapterId }: Chapter) {
  await page.goto(`/#/p/${projectId}/${chapterId}`);
  // A busy CI runner can take longer than the usual 5 s to open a chapter; the tests check what follows, not how fast it opens.
  await expect(saveState(page)).toHaveText("Saved", { timeout: 15_000 });
  return page.locator(".cm-content");
}

/** The save status at the foot of the novel view: Saved, Writing, Offline… */
export const saveState = (page: Page) => page.locator(".save-state").first();

/** Type at the end of the chapter, as a writer would. */
export async function typeAtEnd(page: Page, text: string) {
  await page.locator(".cm-content").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(text);
}

/** The text of every History copy of a chapter. */
export async function historyTexts(request: APIRequestContext, chapterId: string): Promise<string[]> {
  const list: { id: string }[] = await (await request.get(`${API}/api/chapters/${chapterId}/history`)).json();
  return Promise.all(list.map(async ({ id }) =>
    (await (await request.get(`${API}/api/chapters/${chapterId}/history/${id}`)).json()).content as string));
}

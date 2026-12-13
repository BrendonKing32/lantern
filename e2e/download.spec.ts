import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";
import { API, newChapter } from "./lantern";

test("downloads everything and restores a whole novel as a new copy", async ({ page, request }) => {
  const text = "The lamps were out along the harbour.\n\n";
  const { projectId } = await newChapter(request, text);
  await request.patch(`${API}/api/projects/${projectId}`, { data: { title: `Download ${projectId}` } });
  expect((await request.post(`${API}/api/projects/${projectId}/bible`, {
    data: { kind: "character", name: "Mara", aliases: ["The lamplighter"], body: "Keeps the lamps." },
  })).ok()).toBe(true);
  const sceneResponse = await request.post(`${API}/api/projects/${projectId}/scenes`, { data: {} });
  expect(sceneResponse.ok()).toBe(true);
  const scene = await sceneResponse.json();
  expect((await request.patch(`${API}/api/scenes/${scene.id}`, { data: { title: "Not yet written" } })).ok()).toBe(true);
  await newChapter(request, "A second novel, so the zip holds more than one.");

  await page.goto("/");
  const downloading = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download everything" }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toMatch(/^Lantern \d{4}-\d{2}-\d{2}\.zip$/);
  const bytes = await readFile(await download.path());

  // The zip came through the real Worker's stream whole, with this novel's chapter as written.
  const zip = unzipSync(new Uint8Array(bytes));
  const folder = `Download ${projectId}`;
  expect(strFromU8(zip[`${folder}/chapters/01 Chapter 1.md`] ?? new Uint8Array())).toBe(text);
  expect(JSON.parse(strFromU8(zip[`${folder}/lantern.json`])).project.id).toBe(projectId);

  await page.getByRole("button", { name: "Import a manuscript" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.locator('input[type="file"]').setInputFiles({ name: download.suggestedFilename(), mimeType: "application/zip", buffer: bytes });
  // The zip holds every novel; pick which one to import.
  const novel = dialog.getByRole("combobox", { name: "Novel", exact: true });
  await expect(novel.locator("option", { hasText: folder })).toHaveCount(1);
  const other = (await novel.locator("option").allTextContents()).find((title) => title !== folder) ?? "";
  await novel.selectOption({ label: other });
  await expect(dialog.getByLabel("Novel title")).toHaveValue(other);
  await novel.selectOption({ label: folder });
  await expect(dialog.getByLabel("Novel title")).toHaveValue(folder);
  await expect(dialog.getByText("The lamps were out along the harbour.")).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "Restore a novel" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Merge with previous" })).toHaveCount(0);
  await expect(dialog.getByLabel("Chapter title")).toHaveAttribute("readonly", "");
  await dialog.getByLabel("Novel title").fill(`Restored ${projectId}`);
  const restoring = page.waitForResponse((response) => response.url().endsWith("/api/restores") && response.request().method() === "POST");
  await dialog.getByRole("button", { name: "Restore", exact: true }).click();
  const response = await restoring;
  expect(response.status()).toBe(201);
  const restored = await response.json();
  expect(restored.projectId).not.toBe(projectId);
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".cm-content")).toContainText("The lamps were out along the harbour.");
  const chapter = await (await request.get(`${API}/api/chapters/${restored.firstChapterId}`)).json();
  expect(chapter.content).toBe(text);
  const entries = await (await request.get(`${API}/api/projects/${restored.projectId}/bible`)).json();
  expect(entries).toEqual([expect.objectContaining({ name: "Mara", aliases: ["The lamplighter"], body: "Keeps the lamps." })]);
  const scenes = await (await request.get(`${API}/api/projects/${restored.projectId}/scenes`)).json();
  expect(scenes.scenes).toEqual([expect.objectContaining({ title: "Not yet written", chapter_id: null })]);
});

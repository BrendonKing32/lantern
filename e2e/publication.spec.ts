import { readFile } from "node:fs/promises";
import { strFromU8, unzipSync } from "fflate";
import { expect, test, type Page } from "@playwright/test";
import { DEFAULT_PUBLICATION } from "../shared/types";
import { API, newChapter, openChapter, serverChapter } from "./lantern";

async function openExport(page: Page) {
  await page.locator(".desk-more > summary").filter({ hasText: /^More/ }).click();
  await page.getByRole("button", { name: "Export", exact: true }).click();
}

test("saves exact publication matter, reloads it, and exports EPUB without changing chapters", async ({ page, request }) => {
  const text = "# Chapter 1\n\nMara waited.\r\n\n***\n\nThen she left.";
  const chapter = await newChapter(request, text);
  const before = await serverChapter(request, chapter.chapterId);
  await openChapter(page, chapter);
  await openExport(page);
  const dialog = page.getByRole("dialog", { name: /Export/ });
  await dialog.locator("summary").click();
  await dialog.getByLabel("Publication author", { exact: true }).fill("A. Writer");
  await dialog.getByLabel("Series", { exact: true }).fill("Mara & friends");
  await dialog.getByLabel("Language tag").fill("fr-CA");
  await dialog.getByRole("textbox", { name: "Dedication", exact: true }).fill("  For you.\n\n*Always.*  ");
  await dialog.getByRole("textbox", { name: "About the author", exact: true }).fill("My life.");
  await expect(dialog.getByRole("button", { name: "Export", exact: true })).toBeDisabled();
  await dialog.getByRole("button", { name: "Save publication settings" }).click();
  await expect(dialog.getByText("Publication settings saved.")).toBeVisible();
  const saved = await (await request.get(`${API}/api/projects/${chapter.projectId}/publication`)).json();
  expect(saved.dedication).toBe("  For you.\n\n*Always.*  ");
  expect(saved.version).toBe(1);
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();

  await openExport(page);
  await dialog.locator("summary").click();
  await expect(dialog.getByRole("textbox", { name: "Dedication", exact: true })).toHaveValue(saved.dedication);
  await dialog.getByRole("radio", { name: /EPUB/ }).check();
  await dialog.getByRole("checkbox", { name: /Include saved publication/ }).check();
  const downloadPromise = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Export", exact: true }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/\.epub$/);
  const zip = unzipSync(await readFile((await download.path())!));
  expect(strFromU8(zip["OEBPS/content.opf"])).toContain("<dc:language>fr-CA</dc:language>");
  expect(strFromU8(zip["OEBPS/matter-dedication.xhtml"])).toContain("<em>Always.</em>");
  expect(strFromU8(zip["OEBPS/chapter-001.xhtml"])).toContain("Mara waited.");
  expect(await serverChapter(request, chapter.chapterId)).toEqual(before);
});

test("retains stale publication form text and confirms unsaved close at phone width", async ({ page, request }) => {
  const chapter = await newChapter(request, "My chapter.");
  await openChapter(page, chapter);
  await openExport(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const dialog = page.getByRole("dialog", { name: /Export/ });
  await dialog.locator("summary").click();
  await dialog.getByRole("textbox", { name: "Dedication", exact: true }).fill("My unsaved dedication.");
  expect((await request.put(`${API}/api/projects/${chapter.projectId}/publication`, {
    data: { ...DEFAULT_PUBLICATION, dedication: "Other device." },
  })).ok()).toBe(true);
  await dialog.getByRole("button", { name: "Save publication settings" }).click();
  await expect(dialog.getByRole("alert")).toContainText("changed on another device");
  await expect(dialog.getByRole("textbox", { name: "Dedication", exact: true })).toHaveValue("My unsaved dedication.");
  expect(await dialog.evaluate((element) => element.getBoundingClientRect().width)).toBeLessThanOrEqual(390);
  page.once("dialog", (confirmation) => confirmation.dismiss());
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toBeVisible();
  page.once("dialog", (confirmation) => confirmation.accept());
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toHaveCount(0);
});

test("keeps ordinary exports usable when publication loading fails", async ({ page, request }) => {
  const chapter = await newChapter(request, "My chapter.");
  await openChapter(page, chapter);
  await page.route("**/publication", (route) => route.abort());
  await openExport(page);
  const dialog = page.getByRole("dialog", { name: /Export/ });
  await dialog.getByRole("radio", { name: /EPUB/ }).check();
  await dialog.locator("summary").click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(dialog.getByRole("checkbox", { name: /Include saved publication/ })).toBeDisabled();
  const downloadPromise = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Export", exact: true }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/\.epub$/);
});

test("downloads the selected print interior from the publication form", async ({ page, request }) => {
  const chapter = await newChapter(request, "Mara waited.\n\n***\n\nThen she left.");
  expect((await request.put(`${API}/api/projects/${chapter.projectId}/publication`, {
    data: { ...DEFAULT_PUBLICATION, trim: "5x8", copyright: "My rights", author: "A. Writer" },
  })).ok()).toBe(true);
  await openChapter(page, chapter);
  await openExport(page);
  const dialog = page.getByRole("dialog", { name: /Export/ });
  await dialog.getByRole("radio", { name: /^PDF/ }).check();
  await dialog.getByRole("checkbox", { name: /Include saved publication/ }).check();
  const downloadPromise = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Export", exact: true }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/\.pdf$/);
  const bytes = await readFile((await download.path())!);
  expect(bytes.toString("latin1")).toContain("/MediaBox [0 0 360 576]");
});

test("publishes only the selected attachment and retains failed offline settings in Parchment", async ({ page, request, context }) => {
  const chapter = await newChapter(request, "My chapter.");
  const project = `${API}/api/projects/${chapter.projectId}`;
  const entry = await (await request.post(`${project}/bible`, { data: { kind: "note", name: "Art" } })).json();
  const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==", "base64");
  const images: string[] = [];
  for (const name of ["Cover.png", "Private map.png"]) {
    const response = await request.post(`${project}/attachments`, { multipart: {
      entry_id: entry.id, width: "1", height: "1",
      file: { name, mimeType: "image/png", buffer: image },
    } });
    expect(response.ok()).toBe(true);
    const attachment = await response.json();
    images.push(attachment.id);
    expect((await request.patch(`${API}/api/attachments/${attachment.id}`, {
      data: { caption: "Private caption never published" },
    })).ok()).toBe(true);
  }
  await page.goto("/#/");
  await page.getByRole("combobox", { name: "Theme", exact: true }).selectOption("parchment");
  await openChapter(page, chapter);
  await openExport(page);
  const dialog = page.getByRole("dialog", { name: /Export/ });
  await dialog.locator("summary").click();
  await dialog.getByRole("combobox", { name: "EPUB cover", exact: true }).selectOption(images[0]);
  await dialog.getByRole("button", { name: "Save publication settings" }).click();
  await expect(dialog.getByText("Publication settings saved.")).toBeVisible();
  await dialog.getByRole("radio", { name: /EPUB/ }).check();
  await dialog.getByRole("checkbox", { name: /Include saved publication/ }).check();
  const downloadPromise = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Export", exact: true }).click();
  const download = await downloadPromise;
  const zip = unzipSync(await readFile((await download.path())!));
  expect(zip["OEBPS/cover.png"]).toEqual(new Uint8Array(image));
  expect(Object.keys(zip).filter((path) => path.endsWith(".png"))).toEqual(["OEBPS/cover.png"]);
  for (const bytes of Object.values(zip)) expect(strFromU8(bytes)).not.toContain("Private caption");

  await openExport(page);
  await dialog.locator("summary").click();
  await dialog.getByRole("textbox", { name: "Epigraph", exact: true }).fill("Unsaved thought.");
  await context.setOffline(true);
  await dialog.getByRole("button", { name: "Save publication settings" }).click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(dialog.getByRole("textbox", { name: "Epigraph", exact: true })).toHaveValue("Unsaved thought.");
  await context.setOffline(false);
  await dialog.getByRole("button", { name: "Save publication settings" }).click();
  await expect(dialog.getByText("Publication settings saved.")).toBeVisible();
});

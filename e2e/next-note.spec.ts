// A note for next time (docs/design/next-time-note.md).
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import type { NextNote } from "../shared/types";
import { API, newChapter, openChapter, saveState, type Chapter } from "./lantern";

const strip = (page: Page) => page.getByRole("region", { name: "Note for next time" });
const box = (page: Page) => page.getByRole("form", { name: "Note for next time" });
const words = (page: Page) => box(page).getByRole("textbox");
const button = (page: Page, name: string) => strip(page).getByRole("button", { name, exact: true });

async function openBox(page: Page, menu = "Tools") {
  await page.locator(".desk-more > summary", { hasText: menu }).click();
  await page.locator(".desk-more-menu").getByRole("button", { name: "Note for next time", exact: true }).click();
  await expect(words(page)).toBeFocused();
}

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

/** Leave a note through the API, as another device would. */
async function leave(request: APIRequestContext, { projectId, chapterId }: Chapter, body: string, was: string | null = null, leftAt?: string): Promise<NextNote> {
  const res = await request.put(`${API}/api/projects/${projectId}/next-note`, { data: { body, chapterId, was, leftAt } });
  expect(res.ok()).toBe(true);
  return res.json();
}

const noteOf = async (request: APIRequestContext, { projectId }: Chapter): Promise<NextNote | null> =>
  (await (await request.get(`${API}/api/projects/${projectId}`)).json()).next_note;

async function addChapter(request: APIRequestContext, { projectId }: Chapter, title: string): Promise<Chapter> {
  const { id } = await (await request.post(`${API}/api/projects/${projectId}/chapters`, { data: { title } })).json();
  return { projectId, chapterId: id };
}

test("leaves a note, shows it after a reload, opens its chapter, marks it done and undoes that", async ({ page, request }) => {
  const first = await newChapter(request, "The harbour was dark.");
  const ferry = await addChapter(request, first, "The ferry");
  await openChapter(page, ferry);
  await expect(strip(page)).toHaveCount(0);

  await openBox(page);
  await expect(box(page).getByRole("button", { name: "Save" })).toBeDisabled();
  await page.keyboard.type("Mara finds the key.");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(page.locator(".cuts-notice")).toContainText("Saved for next time.");
  await expect(box(page)).toHaveCount(0);
  await expect(strip(page)).toHaveCount(0);
  await expect(page.locator(".desk-more > summary", { hasText: "Tools" })).toBeFocused();
  expect(await noteOf(request, first)).toMatchObject({ body: "Mara finds the key.", chapter_id: ferry.chapterId });

  await openChapter(page, first);
  await page.reload();
  await expect(strip(page)).toContainText("Last time you left a note, just now: Mara finds the key.");
  await button(page, "Go to The ferry").click();
  await expect(page.locator(".page-title")).toHaveText("The ferry");
  await expect(button(page, "Go to The ferry")).toHaveCount(0);
  // Opening the chapter doesn't use it up.
  await expect(strip(page)).toContainText("Mara finds the key.");

  const before = await noteOf(request, first);
  await button(page, "Done").click();
  await expect(strip(page)).toContainText("You marked the note done.");
  await expect(button(page, "Undo")).toBeFocused();
  expect(await noteOf(request, first)).toBeNull();
  await button(page, "Undo").click();
  await expect(strip(page)).toContainText("Mara finds the key.");
  expect(await noteOf(request, first)).toEqual(before);

  await button(page, "Done").click();
  await expect(strip(page)).toContainText("You marked the note done.");
  await page.reload();
  await expect(saveState(page)).toHaveText("Saved");
  await expect(strip(page)).toHaveCount(0);
});

test("says when it was left, keeps its chapter through Edit, and stays hidden until a reload", async ({ page, request }) => {
  const first = await newChapter(request, "The harbour was dark.");
  const ferry = await addChapter(request, first, "The ferry");
  await leave(request, ferry, "Mara finds the kye.", null, daysAgo(3));
  await openChapter(page, first);
  await expect(strip(page)).toContainText("Last time you left a note, 3 days ago: Mara finds the kye.");

  await button(page, "Edit").click();
  await expect(words(page)).toHaveValue("Mara finds the kye.");
  await words(page).fill("Mara finds the key.");
  await box(page).getByRole("button", { name: "Save" }).click();
  await expect(box(page)).toHaveCount(0);
  await expect(strip(page)).toHaveCount(0);
  expect(await noteOf(request, first)).toMatchObject({ body: "Mara finds the key.", chapter_id: ferry.chapterId });

  await page.reload();
  await button(page, "Hide").click();
  await expect(strip(page)).toHaveCount(0);
  // Back from the shelf, in the same tab, it's still put away.
  await page.evaluate(() => { location.hash = "#/"; });
  await expect(page.locator(".desk-bar")).toHaveCount(0);
  await page.evaluate((hash) => { location.hash = hash; }, `#/p/${first.projectId}/${first.chapterId}`);
  await expect(saveState(page)).toHaveText("Saved");
  await expect(strip(page)).toHaveCount(0);
  await page.reload();
  await expect(strip(page)).toContainText("Mara finds the key.");

  // A deleted chapter isn't mentioned.
  await expect(button(page, "Go to The ferry")).toBeVisible();
  expect((await request.delete(`${API}/api/chapters/${ferry.chapterId}`)).ok()).toBe(true);
  await page.reload();
  await expect(strip(page)).toContainText("Mara finds the key.");
  await expect(strip(page).getByRole("button", { name: /^Go to/ })).toHaveCount(0);

  await page.getByRole("button", { name: "Focus", exact: true }).click();
  await expect(strip(page)).toHaveCount(0);
});

test("keeps what's typed when another device changed the note, or while looking elsewhere", async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 800 }); // wide enough for the views' own buttons
  const chapter = await newChapter(request, "The harbour was dark.");
  const first = await leave(request, chapter, "First");
  await openChapter(page, chapter);
  await openBox(page);
  await words(page).fill("From the desk");

  await page.getByRole("button", { name: "Corkboard", exact: true }).click();
  await expect(box(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Write", exact: true }).click();
  await expect(words(page)).toHaveValue("From the desk");

  const phone = await leave(request, chapter, "From the phone", first.updated_at);
  await box(page).getByRole("button", { name: "Save" }).click();
  await expect(box(page)).toContainText("This note was changed on another device.");
  await expect(box(page).locator("blockquote")).toHaveText("From the phone");
  await expect(words(page)).toHaveValue("From the desk");
  expect(await noteOf(request, chapter)).toEqual(phone);
  await box(page).getByRole("button", { name: "Save" }).click();
  await expect(box(page)).toHaveCount(0);
  const desk = await noteOf(request, chapter);
  expect(desk?.body).toBe("From the desk");

  // Done doesn't delete a note the writer hasn't seen.
  await page.reload();
  await expect(strip(page)).toContainText("From the desk");
  await leave(request, chapter, "From the phone again", desk!.updated_at);
  await button(page, "Done").click();
  await expect(strip(page)).toContainText("This note was changed on another device.");
  await expect(strip(page)).toContainText("From the phone again");
  expect((await noteOf(request, chapter))?.body).toBe("From the phone again");
});

test("shows the note kept on this device offline, and says that changing it needs a connection", async ({ page, context, request }) => {
  const chapter = await newChapter(request, "The harbour was dark.");
  await leave(request, chapter, "An older note");
  await openChapter(page, chapter);
  await openBox(page);
  await words(page).fill("Mara finds the key.");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(box(page)).toHaveCount(0);

  // The novel's details can't be reached, so they come from this device, with the note just saved.
  await page.route(`**/api/projects/${chapter.projectId}`, (route) => route.abort());
  await page.reload();
  await expect(strip(page)).toContainText("Mara finds the key.");

  await context.setOffline(true);
  const needs = "Your note needs a connection. Reconnect and try again.";
  await button(page, "Done").click();
  await expect(strip(page).getByRole("alert")).toHaveText(needs);
  await button(page, "Edit").click();
  await expect(strip(page).getByRole("alert")).toHaveText(needs);
  await expect(box(page)).toHaveCount(0);
  await openBox(page);
  await expect(words(page)).toHaveValue("Mara finds the key.");
  await words(page).fill("Mara loses the key.");
  await box(page).getByRole("button", { name: "Save" }).click();
  await expect(box(page).getByRole("alert")).toHaveText(needs);
  await expect(words(page)).toHaveValue("Mara loses the key.");
  expect((await noteOf(request, chapter))?.body).toBe("Mara finds the key.");

  await context.setOffline(false);
  await box(page).getByRole("button", { name: "Save" }).click();
  await expect(box(page)).toHaveCount(0);
  expect((await noteOf(request, chapter))?.body).toBe("Mara loses the key.");
});

test("won't save a note that's too long, and says so without cutting it", async ({ page, request }) => {
  const chapter = await newChapter(request);
  await openChapter(page, chapter);
  await openBox(page);
  await words(page).fill("x".repeat(501));
  await expect(box(page)).toContainText("501 of 500 characters. Shorten it to save.");
  await expect(box(page).getByRole("button", { name: "Save" })).toBeDisabled();
  await box(page).getByRole("button", { name: "Cancel" }).click();
  await expect(box(page)).toHaveCount(0);
  expect(await noteOf(request, chapter)).toBeNull();
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("shows three lines with the rest behind More, and leaves a note from there", async ({ page, request }) => {
    const first = await newChapter(request, "The harbour was dark.");
    const ferry = await addChapter(request, first, "The ferry that never once came back to the harbour again");
    const note = await leave(request, ferry, "Mara finds the key under the third lamp. ".repeat(8).trim(), null, daysAgo(2));
    await openChapter(page, first);
    const text = strip(page).locator(".next-note-text");
    const lines = () => text.evaluate((el) => Math.round(el.clientHeight / parseFloat(getComputedStyle(el).lineHeight)));
    await expect(text).toContainText("2 days ago");
    await expect.poll(lines).toBe(3);
    await button(page, "More").click();
    await expect.poll(lines).toBeGreaterThan(6);
    await button(page, "Less").click();
    await expect.poll(lines).toBe(3);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    await openBox(page, "More");
    await expect(words(page)).toHaveValue(note.body);
    await words(page).fill("Short now.");
    // Clear of the desk bar, so Done and More stay in reach.
    const bar = (await page.locator(".desk-bar").boundingBox())!;
    expect((await box(page).boundingBox())!.y).toBeGreaterThanOrEqual(bar.y + bar.height);
    await box(page).getByRole("button", { name: "Save" }).tap();
    await expect(box(page)).toHaveCount(0);
    await page.reload();
    await expect(strip(page)).toContainText("Short now.");
    await expect(button(page, "More")).toHaveCount(0);
  });
});

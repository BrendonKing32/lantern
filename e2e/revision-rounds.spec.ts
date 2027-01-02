// Revision rounds in Revision pass, Tools and the chapter list (docs/design/revision-rounds.md).
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import type { Milestone, RevisionRound } from "../shared/types";
import { API, newChapter, openChapter, saveState, serverChapter, typeAtEnd, type Chapter } from "./lantern";

async function addChapter(request: APIRequestContext, { projectId }: Chapter, title: string, content: string): Promise<string> {
  const { id } = await (await request.post(`${API}/api/projects/${projectId}/chapters`, { data: { title } })).json();
  expect((await request.put(`${API}/api/chapters/${id}`, { data: { content, baseVersion: 0 } })).ok()).toBe(true);
  return id;
}

/** A novel of three chapters: Ford, Ferry and Storm. */
async function novel(request: APIRequestContext) {
  const first = await newChapter(request, "The ford was lost.");
  expect((await request.patch(`${API}/api/chapters/${first.chapterId}`, { data: { title: "Ford" } })).ok()).toBe(true);
  const ferry = await addChapter(request, first, "Ferry", "Mara waited by the ferry.\n\nNobody came.");
  const storm = await addChapter(request, first, "Storm", "Then the storm.");
  return { ...first, ferry, storm };
}

const roundsOf = async (request: APIRequestContext, { projectId }: Chapter): Promise<RevisionRound[]> =>
  (await request.get(`${API}/api/projects/${projectId}/rounds`)).json();
const milestonesOf = async (request: APIRequestContext, { projectId }: Chapter): Promise<Milestone[]> =>
  (await request.get(`${API}/api/projects/${projectId}/milestones`)).json();

/** Start a round through the API, from a milestone made the same way. */
async function startedRound(request: APIRequestContext, { projectId }: Chapter, name = "Dialogue only"): Promise<RevisionRound> {
  const milestone: Milestone = await (await request.post(`${API}/api/projects/${projectId}/milestones`, { data: { name } })).json();
  const res = await request.post(`${API}/api/projects/${projectId}/rounds`, { data: { id: crypto.randomUUID(), name, milestoneId: milestone.id } });
  expect(res.status()).toBe(201);
  return res.json();
}

async function chooseView(page: Page, name: string) {
  const menu = page.locator(".view-menu > summary");
  if (await menu.count()) await menu.click();
  await page.getByRole("group", { name: "View", exact: true }).getByRole("button", { name, exact: true }).click();
}

const round = (page: Page, name = "Dialogue only") => page.getByRole("region", { name: `Round ${name}` });
const tick = (page: Page, title: string) => page.getByRole("checkbox", { name: `${title}: done in this round` });
const inList = (page: Page, title: string) => page.locator(".chapters .chapter").filter({ has: page.locator(".chapter-title", { hasText: title }) });
const startButton = (page: Page) => page.getByRole("button", { name: "Start a round", exact: true });

test("a round starts from a milestone, is ticked off from both places, and finishes", async ({ page, request }) => {
  const book = await novel(request);
  await openChapter(page, book);
  await typeAtEnd(page, " Not saved yet.");
  await chooseView(page, "Revision pass");
  await expect(page.locator(".chapter-round")).toHaveCount(0);

  await startButton(page).click();
  await expect(page.getByText("This saves a milestone first, so you can see what the round changes.")).toBeVisible();
  await page.getByLabel("Aim").fill("Dialogue only");
  await page.getByLabel("Note (optional)").fill("Listen to Mara.");
  await page.getByRole("button", { name: "Start the round" }).click();

  await expect(round(page)).toContainText("Listen to Mara.");
  await expect(round(page)).toContainText("0 of 3 chapters done");
  await expect(round(page).getByRole("heading")).toBeFocused();
  // What was typed is in the milestone, so nothing has changed since.
  const [milestone] = await milestonesOf(request, book);
  expect(milestone).toMatchObject({ name: "Dialogue only", word_count: 17 });
  expect(await roundsOf(request, book)).toMatchObject([{ milestone_id: milestone.id, start_words: 17 }]);
  await expect(round(page).getByText("Same length")).toHaveCount(3);

  await tick(page, "Ford").check();
  await expect(round(page)).toContainText("1 of 3 chapters done");
  await expect(inList(page, "Ford").getByText("Done in this round")).toBeAttached();

  // Next chapter opens the first without a tick, and Tools ticks it there.
  await round(page).getByRole("button", { name: "Next chapter" }).click();
  await expect(page.locator(".page-title")).toHaveText("Ferry");
  await expect(saveState(page)).toHaveText("Saved");
  await typeAtEnd(page, " Not even Tom.");
  await page.locator(".desk-more > summary", { hasText: "Tools" }).click();
  const tool = page.locator(".tools-menu").getByRole("button", { name: "Done in this round" });
  await expect(tool).toHaveAttribute("aria-pressed", "false");
  await tool.click();
  await expect(inList(page, "Ferry").getByText("Done in this round")).toBeAttached();
  await expect.poll(async () => (await roundsOf(request, book))[0].done_chapter_ids).toEqual([book.chapterId, book.ferry]);

  await chooseView(page, "Revision pass");
  await expect(tick(page, "Ferry")).toBeChecked();
  await expect(round(page).getByText("+3 words")).toBeVisible();
  // A new chapter joins without a tick.
  await page.getByRole("button", { name: "Add chapter" }).click();
  await chooseView(page, "Revision pass");
  await expect(round(page)).toContainText("2 of 4 chapters done");
  await expect(round(page).getByText("New, 0 words")).toBeVisible();

  const asked: string[] = [];
  page.on("dialog", (dialog) => { asked.push(dialog.message()); void (asked.length === 1 ? dialog.dismiss() : dialog.accept()); });
  await round(page).getByRole("button", { name: "Finish" }).click();
  await expect(round(page)).toBeVisible();
  await round(page).getByRole("button", { name: "Finish" }).click();
  await expect(startButton(page)).toBeFocused();
  expect(asked).toEqual(Array(2).fill("2 chapters aren't ticked. Finish anyway?"));
  await expect(page.locator(".chapter-round")).toHaveCount(0);
  expect(await roundsOf(request, book)).toMatchObject([{ end_words: 20, finished_at: expect.any(String) }]);
  await chooseView(page, "Write");
  await page.locator(".desk-more > summary", { hasText: "Tools" }).click();
  await expect(page.locator(".tools-menu").getByRole("button", { name: "Done in this round" })).toHaveCount(0);
});

test("a round that can't start keeps its milestone and tries again with it", async ({ page, request }) => {
  const book = await novel(request);
  await openChapter(page, book);
  await chooseView(page, "Revision pass");
  let tries = 0;
  // The first request never arrives. The second does, but its answer is lost.
  await page.route("**/api/projects/*/rounds", async (route) => {
    if (route.request().method() !== "POST" || ++tries > 2) return route.continue();
    if (tries === 2) await route.fetch();
    return route.abort();
  });
  await startButton(page).click();
  await page.getByLabel("Aim").fill("Dialog");
  await page.getByRole("button", { name: "Start the round" }).click();
  await expect(page.getByRole("alert")).toContainText("The milestone is saved, but the round didn't start.");
  await page.getByLabel("Aim").fill("Dialogue only");
  await page.getByRole("button", { name: "Start the round" }).click();
  await expect(round(page)).toBeVisible();
  expect(await milestonesOf(request, book)).toMatchObject([{ name: "Dialogue only" }]);
  expect(await roundsOf(request, book)).toHaveLength(1);
});

test("a round already open on another device is shown instead, with no milestone made", async ({ page, request }) => {
  const book = await novel(request);
  await openChapter(page, book);
  await chooseView(page, "Revision pass");
  await startButton(page).click();
  await startedRound(request, book, "Pace");
  await page.getByLabel("Aim").fill("Dialogue only");
  await page.getByRole("button", { name: "Start the round" }).click();
  await expect(round(page, "Pace")).toBeVisible();
  await expect(page.getByText("This round was already open, so a new one wasn't started. Finish it first.")).toBeVisible();
  expect(await milestonesOf(request, book)).toHaveLength(1);
});

test("a tick that isn't saved comes off again and says so", async ({ page, request }) => {
  const book = await novel(request);
  await startedRound(request, book);
  await openChapter(page, book);
  await chooseView(page, "Revision pass");
  await page.route("**/api/rounds/*/chapters/*", (route) => route.abort());
  await tick(page, "Ferry").click();
  await expect(round(page).getByRole("alert")).toContainText("The tick wasn't saved.");
  await expect(tick(page, "Ferry")).not.toBeChecked();
  await expect(round(page)).toContainText("0 of 3 chapters done");
});

test("splitting a ticked chapter ticks both halves, and joining to one without a tick takes it off", async ({ page, request }) => {
  const book = await novel(request);
  const { id } = await startedRound(request, book);
  expect((await request.put(`${API}/api/rounds/${id}/chapters/${book.ferry}`, { data: { done: true } })).ok()).toBe(true);
  await openChapter(page, { ...book, chapterId: book.ferry });
  await expect(page.locator(".chapter-round")).toHaveCount(1);
  await page.locator(".cm-content").focus();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.press("Home");
  await page.locator(".desk-more > summary", { hasText: "Tools" }).click();
  await page.locator(".tools-menu").getByRole("button", { name: "Split chapter here" }).click();
  const dialog = page.locator("dialog.split-join");
  await dialog.getByRole("textbox").fill("Nobody");
  await dialog.getByRole("button", { name: /^Split/ }).click();
  await expect(inList(page, "Nobody").getByText("Done in this round")).toBeAttached();
  await expect(page.locator(".chapter-round")).toHaveCount(2);

  const menu = inList(page, "Nobody").locator(".chapter-actions");
  await menu.locator("summary").click();
  await menu.getByRole("button", { name: "Join to next chapter" }).click();
  await dialog.getByRole("button", { name: /^Join/ }).click();
  await expect(page.locator(".chapters .chapter")).toHaveCount(3);
  await expect(page.locator(".chapter-round")).toHaveCount(1);
  expect((await serverChapter(request, book.ferry)).content).toBe("Mara waited by the ferry.");
});

test("on a phone, the round fits and Done in this round is under More", async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const book = await novel(request);
  await startedRound(request, book);
  await openChapter(page, book);
  await page.locator(".desk-more > summary", { hasText: "More" }).click();
  await page.locator(".desk-more-menu").getByRole("button", { name: "Done in this round" }).click();
  await chooseView(page, "Revision pass");
  await expect(round(page)).toContainText("1 of 3 chapters done");
  await expect(tick(page, "Ford")).toBeChecked();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});

test("offline, the round can be read but not changed", async ({ page, request, context }) => {
  const book = await novel(request);
  await startedRound(request, book);
  await openChapter(page, book);
  await chooseView(page, "Revision pass");
  await expect(round(page).getByText("Same length")).toHaveCount(3);
  await context.setOffline(true);
  await expect(page.getByText("Notes, feedback, findings and drafts need a connection. Reconnect to see them.")).toBeVisible();
  await expect(round(page)).toContainText("0 of 3 chapters done");
  await expect(tick(page, "Ford")).toBeDisabled();
  await expect(round(page).getByRole("button", { name: "Finish" })).toBeDisabled();
  await context.setOffline(false);
  await expect(tick(page, "Ford")).toBeEnabled();
});

for (const [where, width, height] of [["", 1280, 800], [" on a phone", 390, 844]] as const) {
  test(`a round measures its cut, and is compared, reopened and deleted afterwards${where}`, async ({ page, request }) => {
    await page.setViewportSize({ width, height });
    const book = await novel(request);
    const fits = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await openChapter(page, book);
    await chooseView(page, "Revision pass");
    await startButton(page).click();
    await page.getByLabel("Aim").fill("Trim");
    const cut = page.getByRole("spinbutton", { name: "Cut the book by" });
    await cut.fill("51");
    await page.getByRole("button", { name: "Start the round" }).click();
    expect(await cut.evaluate((input: HTMLInputElement) => input.validity.rangeOverflow)).toBe(true);
    await cut.fill("50");
    await fits();
    await page.getByRole("button", { name: "Start the round" }).click();
    const trim = round(page, "Trim");
    await expect(trim).toContainText("14 words when you began, 14 now. 7 to go to 7.");

    // Ferry's seven words go, and then Storm loses two.
    await tick(page, "Ferry").check();
    await expect.poll(async () => (await roundsOf(request, book))[0].done_chapter_ids).toEqual([book.ferry]);
    expect((await request.delete(`${API}/api/chapters/${book.ferry}`)).ok()).toBe(true);
    await page.reload();
    await expect(trim).toContainText("14 words when you began, 7 now. That's the length to reach.");
    await expect(trim).toContainText("0 of 2 chapters done");
    expect((await request.put(`${API}/api/chapters/${book.storm}`, { data: { content: "Storm.", baseVersion: 1 } })).ok()).toBe(true);
    await page.reload();
    await expect(trim).toContainText("5 now. 2 under 7, the length to reach.");
    await fits();

    const comparison = page.getByRole("dialog", { name: "Compare Trim with now" });
    await trim.getByRole("button", { name: "What's changed" }).click();
    await expect(comparison).toContainText("Then: 14 words · Now: 5 words");
    await expect(comparison).toContainText("1 removed");
    await comparison.getByRole("button", { name: "← Back to novel" }).click();
    await expect(comparison).toHaveCount(0);

    page.on("dialog", (dialog) => void dialog.accept());
    await trim.getByRole("button", { name: "Finish" }).click();
    const earlier = page.locator(".round-earlier");
    await earlier.locator("summary").click();
    await expect(earlier).toContainText("14 words before, 5 after. The aim was to cut 50%, to 7.");
    await fits();
    await earlier.getByRole("button", { name: "What changed: Trim" }).click();
    await expect(comparison).toContainText("Then: 14 words · Now: 5 words");
    await comparison.getByRole("button", { name: "← Back to novel" }).click();

    // Another is open, so this one can't be.
    const other = await startedRound(request, book, "Pace");
    await earlier.getByRole("button", { name: "Reopen: Trim" }).click();
    await expect(earlier.getByRole("alert")).toContainText("The round isn't open again. A round is already open in this novel. Finish it first.");
    await expect(round(page, "Pace")).toBeVisible();
    expect((await request.delete(`${API}/api/rounds/${other.id}`)).ok()).toBe(true);
    await page.getByRole("button", { name: "Refresh" }).click();
    await expect(startButton(page)).toBeVisible();
    await earlier.getByRole("button", { name: "Reopen: Trim" }).click();
    await expect(trim.getByRole("heading")).toBeFocused();
    await expect(earlier).toHaveCount(0);

    // Its milestone is deleted on another device, which the page finds out when asked to compare.
    const milestone = (await roundsOf(request, book))[0].milestone_id;
    expect((await request.delete(`${API}/api/milestones/${milestone}`)).ok()).toBe(true);
    await trim.getByRole("button", { name: "What's changed" }).click();
    await expect(trim.getByRole("alert")).toContainText("This round's milestone has been deleted");
    await expect(trim).toContainText("The milestone this round began from has been deleted, so there's nothing to compare.");
    await expect(trim.getByRole("button", { name: "What's changed" })).toHaveCount(0);

    await trim.getByRole("button", { name: "Finish" }).click();
    await earlier.locator("summary").click();
    await expect(earlier).toContainText("has been deleted, so there's nothing to compare.");
    await earlier.getByRole("button", { name: "Delete: Trim" }).click();
    await expect(earlier).toHaveCount(0);
    expect(await roundsOf(request, book)).toEqual([]);
  });
}

test("deleting a round keeps its milestone, and earlier rounds can be read offline", async ({ page, request, context }) => {
  const book = await novel(request);
  for (const name of ["Pace", "Dialogue only"]) {
    const { id } = await startedRound(request, book, name);
    expect((await request.patch(`${API}/api/rounds/${id}`, { data: { finished: true } })).ok()).toBe(true);
  }
  await openChapter(page, book);
  await chooseView(page, "Revision pass");
  const earlier = page.locator(".round-earlier");
  await earlier.locator("summary").click();
  await expect(earlier.locator("li .round-earlier-name")).toHaveText(["Dialogue only", "Pace"]);
  const asked: string[] = [];
  page.on("dialog", (dialog) => { asked.push(dialog.message()); void dialog.accept(); });
  await earlier.getByRole("button", { name: "Delete: Pace" }).click();
  await expect(earlier.locator("li .round-earlier-name")).toHaveText(["Dialogue only"]);
  await expect(earlier.locator("summary")).toBeFocused();
  expect(asked).toEqual(["Delete the round “Pace” and its ticks? Its milestone stays."]);
  expect((await milestonesOf(request, book)).map((m) => m.name).sort()).toEqual(["Dialogue only", "Pace"]);

  await context.setOffline(true);
  await expect(page.getByText("Notes, feedback, findings and drafts need a connection. Reconnect to see them.")).toBeVisible();
  await expect(earlier).toContainText("14 words before, 14 after.");
  await expect(earlier.getByRole("button", { name: "Reopen: Dialogue only" })).toBeDisabled();
});

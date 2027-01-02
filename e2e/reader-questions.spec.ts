// Questions a review link asks its readers, and their answers (docs/design/reader-questions.md, step 2).
import { expect, test, type APIRequestContext, type Browser, type Page } from "@playwright/test";
import type { ShareQuestion } from "../shared/types";
import { API, newChapter, openChapter as openNovelChapter } from "./lantern";

const LONG = Array.from({ length: 120 }, (_, i) => `Paragraph ${i + 1}. The boats went out before light and nobody counted them.`).join("\n\n");

interface Book { projectId: string; chapters: string[] }
interface Link { id: string; token: string }

/** A novel of two chapters: a long one, then a short one. */
async function newBook(request: APIRequestContext, text = LONG): Promise<Book> {
  const { projectId, chapterId } = await newChapter(request, text);
  const second = await (await request.post(`${API}/api/projects/${projectId}/chapters`, { data: { title: "The ferry" } })).json();
  await request.put(`${API}/api/chapters/${second.id}`, { data: { content: "The ferry came in.", baseVersion: 0 } });
  return { projectId, chapters: [chapterId, second.id] };
}
const newLink = async (request: APIRequestContext, book: Book, label = "Beta readers"): Promise<Link> =>
  (await request.post(`${API}/api/projects/${book.projectId}/shares`, { data: { label } })).json();
async function ask(request: APIRequestContext, link: Link, chapterId: string | null, body: string): Promise<string> {
  const response = await request.post(`${API}/api/shares/${link.id}/questions`, { data: { chapterId, body } });
  expect(response.status()).toBe(201);
  return (await response.json()).id;
}
const questionsOf = async (request: APIRequestContext, link: Link): Promise<ShareQuestion[]> =>
  (await request.get(`${API}/api/shares/${link.id}/questions`)).json();
async function answer(request: APIRequestContext, link: Link, id: string, body: string, displayName = "", key: string = crypto.randomUUID()) {
  const question = (await questionsOf(request, link)).find((row) => row.id === id)!.body;
  const response = await request.put(`${API}/api/share/${link.token}/questions/${id}/answer`, { data: { key, question, displayName, body } });
  expect(response.status()).toBe(200);
}

/** A reader: a browser of their own with only the link. */
async function reader(browser: Browser, link: Link, options: Parameters<Browser["newContext"]>[0] = {}) {
  const page = await (await browser.newContext({ reducedMotion: "reduce", ...options })).newPage();
  await page.goto(`/share/${link.token}`);
  await expect(page.locator(".public-manuscript pre")).not.toBeEmpty();
  return page;
}
const asks = (page: Page) => page.getByRole("region", { name: "The author asks" });
const box = (page: Page, question: string) => asks(page).getByRole("textbox", { name: question });
const form = (page: Page, question: string) => asks(page).locator(".public-question").filter({ has: page.getByRole("textbox", { name: question }) });
const send = (page: Page, question: string) => form(page, question).getByRole("button", { name: "Send answer" }).click();
const openChapter = async (page: Page, title: string) => {
  await page.getByRole("combobox", { name: "Chapter", exact: true }).selectOption({ label: title });
  await expect(page.locator(".public-manuscript h2")).toHaveText(title);
  await expect(page.locator(".public-manuscript pre")).not.toBeEmpty();
};

async function openShare(page: Page, book: Book) {
  await page.goto(`/#/p/${book.projectId}`);
  await page.locator(".desk-more summary", { hasText: "More" }).click();
  await page.getByRole("button", { name: "Share", exact: true }).click();
  return page.getByRole("dialog");
}
async function openRevisionPass(page: Page, book: Book) {
  await openNovelChapter(page, { projectId: book.projectId, chapterId: book.chapters[0] });
  const menu = page.locator(".view-menu > summary");
  if (await menu.count()) await menu.click();
  await page.getByRole("group", { name: "View", exact: true }).getByRole("button", { name: "Revision pass", exact: true }).click();
}
const questionItem = (page: Page, words: string) => page.locator(".share-question-list > li").filter({ has: page.locator(".share-question-words", { hasText: words }) });
const noSideways = async (page: Page, selector: string) =>
  expect(await page.locator(selector).evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);

test("a writer asks questions, two readers answer, and the answers are shown side by side and by reader", async ({ browser, page, request }) => {
  const book = await newBook(request);
  const link = await newLink(request, book);
  const share = await openShare(page, book);
  await share.getByRole("button", { name: "Questions (0)" }).click();
  await expect(share.getByText("No questions yet.")).toBeVisible();

  // The chapter list starts at the end of the book. Questions are listed in reading order, not the order added.
  const words = share.getByLabel("New question");
  const place = share.getByLabel("Ask after");
  await expect(place).toHaveValue("");
  await words.fill("Did you guess the ending?");
  await share.getByRole("button", { name: "Add question" }).click();
  await expect(questionItem(page, "Did you guess the ending?")).toContainText("No answers yet");
  await place.selectOption({ label: "Chapter 1" });
  await words.fill("Did you like Tom?");
  await share.getByRole("button", { name: "Add question" }).click();
  await expect(share.locator(".share-question-list .share-question-words")).toHaveText(["Did you like Tom?", "Did you guess the ending?"]);
  await expect(share.getByRole("button", { name: "Questions (2)" })).toBeVisible();
  await questionItem(page, "Did you like Tom?").getByRole("button", { name: "Edit" }).click();
  await share.getByRole("textbox", { name: "Question", exact: true }).fill("Did you believe Tom?");
  await share.getByRole("button", { name: "Save" }).click();
  await expect(questionItem(page, "Did you believe Tom?")).toBeVisible();

  const sam = await reader(browser, link);
  await expect(asks(sam)).toContainText("go only to the author");
  await expect(asks(sam).locator(".public-question")).toHaveCount(1);
  await asks(sam).getByLabel("Your name (optional)").fill("Sam");
  await box(sam, "Did you believe Tom?").fill("Not for a moment.");
  await send(sam, "Did you believe Tom?");
  await expect(form(sam, "Did you believe Tom?")).toContainText("Sent to the author. You can change it here.");
  await openChapter(sam, "The ferry");
  await box(sam, "Did you guess the ending?").fill("On page one.");
  await send(sam, "Did you guess the ending?");
  await expect(form(sam, "Did you guess the ending?")).toContainText("Sent to the author.");

  const other = await reader(browser, link);
  await expect(box(other, "Did you believe Tom?")).toHaveValue("");
  await expect(other.locator("body")).not.toContainText("Not for a moment.");
  await box(other, "Did you believe Tom?").fill("<b>Yes</b>");
  await send(other, "Did you believe Tom?");
  await expect(form(other, "Did you believe Tom?")).toContainText("Sent to the author.");

  // Sam comes back later and changes an answer. The name is still on it.
  await sam.reload();
  await expect(box(sam, "Did you believe Tom?")).toHaveValue("Not for a moment.");
  await expect(form(sam, "Did you believe Tom?")).toContainText("Sent to the author. You can change it here.");
  await box(sam, "Did you believe Tom?").fill("Only at the end.");
  await expect(form(sam, "Did you believe Tom?")).not.toContainText("Sent to the author.");
  await send(sam, "Did you believe Tom?");
  await expect(form(sam, "Did you believe Tom?")).toContainText("Sent to the author.");

  await page.reload();
  await openShare(page, book);
  await share.getByRole("button", { name: "Questions (2)" }).click();
  const tom = questionItem(page, "Did you believe Tom?");
  const cards = tom.locator(".share-answer");
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(0)).toContainText("Sam");
  await expect(cards.nth(0)).toContainText("Only at the end.");
  await expect(cards.nth(1)).toContainText("No name");
  await expect(cards.nth(1)).toContainText("<b>Yes</b>");
  const [left, right] = [await cards.nth(0).boundingBox(), await cards.nth(1).boundingBox()];
  expect([right!.y, right!.x > left!.x]).toEqual([left!.y, true]);
  await expect(tom).toContainText("Answered, so its words can’t change");
  await expect(tom.getByRole("button", { name: "Edit" })).toHaveCount(0);

  // Answered, it can still be moved.
  await tom.getByRole("button", { name: "Move", exact: true }).click();
  await expect(share.getByRole("textbox", { name: "Question", exact: true })).toHaveCount(0);
  await share.getByLabel("Ask after").first().selectOption({ label: "The ferry" });
  await share.getByRole("button", { name: "Save" }).click();
  await expect(tom).toContainText("After “The ferry”");

  await cards.nth(0).getByRole("button", { name: "Mark done" }).click();
  await expect(cards.nth(0)).toContainText("Done");
  await expect(cards.nth(0).getByRole("button", { name: "Reopen" })).toBeVisible();

  await share.getByRole("button", { name: "By reader" }).click();
  const readers = share.locator(".share-readers > li");
  await expect(readers.locator("h4")).toHaveText(["Sam", "No name"]);
  await expect(readers.nth(0).locator(".share-question-words")).toHaveText(["Did you believe Tom?", "Did you guess the ending?"]);
  await expect(readers.nth(0)).toContainText("On page one.");
  page.once("dialog", (dialog) => void dialog.accept());
  await readers.nth(1).getByRole("button", { name: "Delete" }).click();
  await expect(readers).toHaveCount(1);
  await share.getByRole("button", { name: "By reader" }).click();

  // Removing one with an answer asks first.
  const asked: string[] = [];
  page.once("dialog", (dialog) => { asked.push(dialog.message()); void dialog.dismiss(); });
  await tom.getByRole("button", { name: "Remove" }).click();
  await expect.poll(() => asked).toEqual(["Remove this question and its 1 answer? This can’t be undone."]);
  await expect(tom).toBeVisible();
  page.once("dialog", (dialog) => void dialog.accept());
  await tom.getByRole("button", { name: "Remove" }).click();
  await expect(tom).toHaveCount(0);
  await expect(share.getByRole("button", { name: "Questions (1)" })).toBeVisible();
});

test("keeps what a reader typed across chapters and a reload, hints at nothing later, and sends nothing that ties it to their reading", async ({ browser, request }) => {
  const book = await newBook(request);
  const link = await newLink(request, book);
  const first = await ask(request, link, book.chapters[0], "FIRST?");
  await ask(request, link, book.chapters[1], "SECOND?");
  const page = await (await browser.newContext()).newPage();
  const sent: { path: string; body: string }[] = [];
  const received: string[] = [];
  page.on("request", (r) => { if (r.url().includes("/api/")) sent.push({ path: new URL(r.url()).pathname, body: r.postData() ?? "" }); });
  page.on("response", async (r) => { if (r.url().includes("/api/")) received.push(await r.text().catch(() => "")); });
  await page.goto(`/share/${link.token}`);
  await box(page, "FIRST?").fill("Half a thought");
  await expect(page.locator("body")).not.toContainText("SECOND?");
  expect(received.join()).not.toContain("SECOND?");
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain("SECOND?");

  await openChapter(page, "The ferry");
  await expect(asks(page).locator(".public-question")).toHaveCount(1);
  await box(page, "SECOND?").fill("Another");
  await openChapter(page, "Chapter 1");
  await expect(box(page, "FIRST?")).toHaveValue("Half a thought");
  await page.reload();
  await expect(box(page, "FIRST?")).toHaveValue("Half a thought");
  // Typed on in another tab, then back to this older one: it shows the newer text, and doesn't put its own back.
  const tab = await page.context().newPage();
  await tab.goto(`/share/${link.token}`);
  await box(tab, "FIRST?").fill("Half a thought, and the rest");
  await expect(box(page, "FIRST?")).toHaveValue("Half a thought, and the rest");
  await tab.close();
  // And the same when the browser brings back a page it had put aside, which hears of no changes meanwhile.
  await page.evaluate((name) => {
    localStorage.setItem(name, JSON.stringify({ draft: "From a newer copy", sent: null }));
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  }, `lantern:answers:${link.token}:question:${first}`);
  await expect(box(page, "FIRST?")).toHaveValue("From a newer copy");
  await send(page, "FIRST?");
  await expect(form(page, "FIRST?")).toContainText("Sent to the author.");
  await openChapter(page, "The ferry");
  await expect(box(page, "SECOND?")).toHaveValue("Another");

  const kept: Record<string, string> = await page.evaluate(() => ({ ...localStorage }));
  const [readingKey, answerKey] = [kept[`lantern:reader:${link.token}`], kept[`lantern:answers:${link.token}:key`]];
  expect(readingKey).toBeTruthy();
  expect(answerKey).toBeTruthy();
  expect(answerKey).not.toBe(readingKey);
  const answered = sent.filter(({ body }) => body.includes(answerKey));
  expect(answered).toHaveLength(1);
  expect(Object.keys(JSON.parse(answered[0].body)).sort()).toEqual(["body", "displayName", "key", "question"]);
  expect(sent.some(({ path, body }) => path.endsWith("/progress") && body.includes(readingKey))).toBe(true);
  expect(sent.some(({ path, body }) => body.includes(readingKey) && (path.includes("/questions/") || body.includes(answerKey)))).toBe(false);
  expect(sent.some(({ path }) => path.includes(answerKey) || path.includes(readingKey))).toBe(false);
});

test("shows a question's new words before taking an answer to it", async ({ browser, request }) => {
  const book = await newBook(request);
  const link = await newLink(request, book);
  const id = await ask(request, link, book.chapters[0], "Did you like Tom?");
  const gone = await ask(request, link, book.chapters[0], "And Mara?");
  const page = await reader(browser, link);
  await box(page, "Did you like Tom?").fill("Very much.");
  await box(page, "And Mara?").fill("Her too.");
  await request.patch(`${API}/api/share-questions/${id}`, { data: { body: "Did you hate Tom?" } });
  await request.patch(`${API}/api/share-questions/${gone}`, { data: { body: "LATER?", chapterId: book.chapters[1] } });

  await send(page, "Did you like Tom?");
  await expect(form(page, "Did you hate Tom?")).toContainText("The author has changed this question since you opened the chapter.");
  await expect(box(page, "Did you hate Tom?")).toHaveValue("Very much.");
  expect((await questionsOf(request, link)).every((question) => question.answers.length === 0)).toBe(true);
  await send(page, "Did you hate Tom?");
  await expect(form(page, "Did you hate Tom?")).toContainText("Sent to the author.");

  // Moved on and reworded: the new words belong to a chapter this reader hasn't opened.
  await send(page, "And Mara?");
  await expect(form(page, "And Mara?")).toContainText("no longer asks it here");
  await expect(box(page, "And Mara?")).toHaveValue("Her too.");
  await expect(page.locator("body")).not.toContainText("LATER?");
});

test("says why an answer wasn't sent, and keeps it", async ({ browser, request }) => {
  const book = await newBook(request);
  const link = await newLink(request, book);
  const id = await ask(request, link, book.chapters[0], "Why?");
  const removed = await ask(request, link, book.chapters[0], "Who?");
  const page = await reader(browser, link);
  const why = form(page, "Why?");

  await box(page, "Why?").fill("x".repeat(2001));
  await expect(why).toContainText("2,001 of 2,000 characters");
  await send(page, "Why?");
  await expect(why).toContainText("Shorten it to 2,000 or fewer");
  await expect(box(page, "Why?")).toHaveValue("x".repeat(2001));

  await box(page, "Why?").fill("Because.");
  await page.context().setOffline(true);
  await send(page, "Why?");
  await expect(why).toContainText("Check your connection and send it again.");
  await page.context().setOffline(false);

  await box(page, "Who?").fill("Tom.");
  await request.delete(`${API}/api/share-questions/${removed}`);
  await send(page, "Who?");
  await expect(form(page, "Who?")).toContainText("The author no longer asks this question");
  await expect(box(page, "Who?")).toHaveValue("Tom.");

  for (let i = 0; i < 50; i++) await answer(request, link, id, `Take ${i}`, "", "cccccccc-cccc-4ccc-8ccc-cccccccccccc");
  await send(page, "Why?");
  await expect(why).toContainText("Send it again later.");

  await request.delete(`${API}/api/shares/${link.id}`);
  await send(page, "Why?");
  await expect(why).toContainText("This review link has been revoked");
  await expect(box(page, "Why?")).toHaveValue("Because.");
});

test("works with the browser's storage blocked, and says the answer can't be changed later", async ({ browser, request }) => {
  const book = await newBook(request);
  const link = await newLink(request, book);
  await ask(request, link, book.chapters[0], "Why?");
  const page = await (await browser.newContext()).newPage();
  await page.addInitScript(() => Object.defineProperty(window, "localStorage", { get() { throw new DOMException("Blocked", "SecurityError"); } }));
  await page.goto(`/share/${link.token}`);
  await box(page, "Why?").fill("Because.");
  await openChapter(page, "The ferry");
  await expect(asks(page)).toHaveCount(0);
  await openChapter(page, "Chapter 1");
  await expect(box(page, "Why?")).toHaveValue("Because.");
  for (const text of ["Because.", "Because of Tom."]) {
    await box(page, "Why?").fill(text);
    await send(page, "Why?");
    await expect(form(page, "Why?")).toContainText("You can change it until you close this page");
  }
  expect((await questionsOf(request, link))[0].answers).toMatchObject([{ body: "Because of Tom." }]);
});

test("the questions don't count as the chapter when working out how far a reader got", async ({ browser, request }) => {
  const book = await newBook(request);
  const link = await newLink(request, book);
  for (let i = 0; i < 12; i++) await ask(request, link, book.chapters[0], `Question ${i}?`);
  const page = await (await browser.newContext()).newPage();
  const offsets: number[] = [];
  page.on("request", (r) => { if (/\/(progress|stop)$/.test(r.url())) { const b = r.postDataJSON(); offsets.push(b.furthest ?? b.offset); } });
  await page.goto(`/share/${link.token}`);
  await expect.poll(() => offsets.length).toBe(1);
  // One screen into a long chapter, however much there is below it.
  const ratio = await page.locator(".public-manuscript pre").evaluate((pre) => {
    const box = pre.getBoundingClientRect();
    return (innerHeight - box.top) / box.height;
  });
  expect(Math.abs(offsets[0] / LONG.length - ratio)).toBeLessThan(0.03);

  const stop = async () => {
    const before = offsets.length;
    await page.getByRole("button", { name: "I stopped here" }).click();
    await page.locator(".public-stop").getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByText("Thanks. The author will see where you stopped.")).toBeVisible();
    return offsets.slice(before).at(-1)!;
  };
  await page.locator(".public-share").evaluate((main) => { main.scrollTop = document.querySelector(".public-manuscript pre")!.clientHeight / 2; });
  const halfway = await stop();
  expect(halfway / LONG.length).toBeGreaterThan(0.4);
  expect(halfway / LONG.length).toBeLessThan(0.55);
  // Among the questions, the text is all behind them: the end of it, and no further.
  await box(page, "Question 11?").scrollIntoViewIfNeeded();
  expect(await stop()).toBe(LONG.length);
});

test("a revoked link with answers stays listed, for reading only, and its questions can be copied", async ({ page, request }) => {
  const book = await newBook(request);
  const [round, unanswered, next] = [await newLink(request, book, "Round one"), await newLink(request, book, "Nobody"), await newLink(request, book, "Round two")];
  await answer(request, round, await ask(request, round, book.chapters[0], "Did this drag?"), "A little.", "Kim");
  await ask(request, round, null, "Who did it?");
  await ask(request, unanswered, null, "Anyone?");
  const share = await openShare(page, book);
  await expect(share.getByText("Revoked links with answers")).toHaveCount(0);
  page.on("dialog", (dialog) => void dialog.accept());
  for (const label of ["Round one", "Nobody"]) {
    await share.locator(".share-link-controls").filter({ hasText: label }).getByRole("button", { name: "Revoke" }).click();
    await expect(share.locator(".share-link-controls").filter({ hasText: label }).getByRole("button", { name: "Revoke" })).toHaveCount(0);
  }
  const revoked = share.getByRole("region", { name: "Revoked links with answers" });
  await expect(revoked.locator(".share-link-controls")).toHaveCount(1);
  await revoked.getByRole("button", { name: "Questions (2)" }).click();
  await expect(revoked).toContainText("A little.");
  await expect(revoked.getByRole("textbox")).toHaveCount(0);
  await expect(revoked.getByRole("button")).toHaveText(["Questions (2)", "By reader"]);

  await share.locator(".share-link-controls").filter({ hasText: "Round two" }).getByRole("button", { name: "Questions (0)" }).click();
  await share.getByLabel("Copy questions from…").selectOption({ label: "Round one (2)" });
  await share.getByRole("button", { name: "Copy questions" }).click();
  await expect(share.getByText("Copied 2 questions.")).toBeVisible();
  await expect(share.locator(".share-question-list .share-question-words")).toHaveText(["Did this drag?", "Who did it?"]);
  await share.getByRole("button", { name: "Copy questions" }).click();
  await expect(share.getByText("This link already asks all of those.")).toBeVisible();
  expect((await questionsOf(request, next)).map((question) => question.answers)).toEqual([[], []]);
});

test("an answer waits in Revision pass under its question until it's marked done, at the end of the book too", async ({ browser, page, request }) => {
  const book = await newBook(request);
  const link = await newLink(request, book);
  await ask(request, link, book.chapters[0], "Did you believe Tom?");
  await ask(request, link, null, "Did you guess the ending?");
  const sam = await reader(browser, link);
  await asks(sam).getByLabel("Your name (optional)").fill("Sam");
  await box(sam, "Did you believe Tom?").fill("<b>Not</b> for a moment.");
  await send(sam, "Did you believe Tom?");
  await expect(form(sam, "Did you believe Tom?")).toContainText("Sent to the author.");
  await openChapter(sam, "The ferry");
  await box(sam, "Did you guess the ending?").fill("On page one.");
  await send(sam, "Did you guess the ending?");
  await expect(form(sam, "Did you guess the ending?")).toContainText("Sent to the author.");

  await openRevisionPass(page, book);
  const first = page.getByRole("region", { name: "Chapter 1" });
  const end = page.getByRole("region", { name: "The end of the book" });
  await expect(page.locator(".revision-pass-chapter")).toHaveCount(2);
  await expect(page.locator(".revision-pass-chapter").last()).toContainText("The end of the book");
  await expect(first).toContainText("Sam · Beta readers");
  await expect(first.locator(".revision-pass-item-question, .revision-pass-item-detail")).toHaveText(["Did you believe Tom?", "<b>Not</b> for a moment."]);
  await expect(end.locator(".revision-pass-item-question, .revision-pass-item-detail")).toHaveText(["Did you guess the ending?", "On page one."]);
  await expect(end).toContainText("1 item");
  // There is no chapter to open from the end of the book.
  await expect(end.getByRole("button")).toHaveText(["Mark done"]);

  await first.getByRole("button", { name: "Open chapter" }).click();
  await expect(page.locator(".cm-content")).toContainText("Paragraph 1.");
  await openRevisionPass(page, book);
  await first.getByRole("button", { name: "Mark done" }).click();
  await expect(first).toHaveCount(0);
  await end.getByRole("button", { name: "Mark done" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Nothing is waiting for revision.")).toBeVisible();
  expect((await questionsOf(request, link)).every((question) => question.answers.every((row) => row.resolved_at))).toBe(true);

  // New words haven't been dealt with.
  await box(sam, "Did you guess the ending?").fill("On page two.");
  await send(sam, "Did you guess the ending?");
  await expect(form(sam, "Did you guess the ending?")).toContainText("Sent to the author.");
  await page.getByRole("button", { name: "Refresh" }).click();
  await expect(end).toContainText("On page two.");
  await expect(end).toContainText("Changed");
});

test("an answer changed while it's on screen isn't marked done or deleted unread", async ({ page, request }) => {
  const book = await newBook(request, "A short chapter.");
  const link = await newLink(request, book);
  const id = await ask(request, link, book.chapters[0], "Was it short?");
  const key = crypto.randomUUID();
  await answer(request, link, id, "Very.", "Sam", key);

  await openRevisionPass(page, book);
  const item = page.locator(".revision-pass-item");
  await expect(item).toContainText("Very.");
  await answer(request, link, id, "Not really.", "Sam", key);
  await item.getByRole("button", { name: "Mark done" }).click();
  await expect(page.getByRole("alert")).toContainText("The reader has changed this answer");
  await expect(item).toContainText("Not really.");

  const share = await openShare(page, book);
  await share.getByRole("button", { name: "Questions (1)" }).click();
  const card = share.locator(".share-answer");
  await expect(card).toContainText("Not really.");
  await answer(request, link, id, "A little.", "Sam", key);
  page.on("dialog", (dialog) => void dialog.accept());
  await card.getByRole("button", { name: "Delete" }).click();
  await expect(card.getByRole("alert")).toContainText("The reader has changed this answer");
  await expect(card).toContainText("A little.");
  await card.getByRole("button", { name: "Mark done" }).click();
  await expect(card.getByRole("button", { name: "Reopen" })).toBeVisible();
  expect((await questionsOf(request, link))[0].answers).toMatchObject([{ body: "A little.", resolved_at: expect.any(String) }]);
});

test("says which questions the link doesn't ask, and that changes need a connection", async ({ page, request, context }) => {
  const book = await newBook(request);
  const link = await newLink(request, book);
  await ask(request, link, book.chapters[1], "About the ferry?");
  await request.delete(`${API}/api/chapters/${book.chapters[1]}`);
  const share = await openShare(page, book);
  await share.getByRole("button", { name: "Questions (1)" }).click();
  const item = questionItem(page, "About the ferry?");
  await expect(item).toContainText("Not asked: this link doesn’t show this chapter.");

  await share.getByLabel("New question").fill("Kept?");
  await context.setOffline(true);
  await share.getByRole("button", { name: "Add question" }).click();
  await expect(share.getByText("Questions and answers need a connection. Go online and try again.")).toBeVisible();
  await expect(share.getByLabel("New question")).toHaveValue("Kept?");
  await context.setOffline(false);
  await share.getByRole("button", { name: "Add question" }).click();
  await expect(questionItem(page, "Kept?")).toBeVisible();

  await item.getByRole("button", { name: "Edit" }).click();
  await share.getByLabel("Ask after").first().selectOption({ label: "Chapter 1" });
  await share.getByRole("button", { name: "Save" }).click();
  await expect(item).not.toContainText("Not asked");
});

test("asks before closing over a question being written", async ({ page, request }) => {
  const book = await newBook(request);
  const link = await newLink(request, book);
  await ask(request, link, null, "Why?");
  const share = await openShare(page, book);
  await share.getByRole("button", { name: "Questions (1)" }).click();
  const answers = { accept: false };
  const said: string[] = [];
  page.on("dialog", (dialog) => { said.push(dialog.message()); void (answers.accept ? dialog.accept() : dialog.dismiss()); });
  await share.getByLabel("New question").fill("Half a question");
  for (const leave of [() => page.keyboard.press("Escape"), () => page.keyboard.press("Escape"), () => share.getByRole("button", { name: "Close sharing" }).click(),
    () => share.getByRole("button", { name: "Questions (1)" }).click()]) {
    const before = said.length;
    await leave();
    await expect.poll(() => said.length).toBe(before + 1);
    await expect(share.getByLabel("New question")).toHaveValue("Half a question");
  }
  // Escape in an open edit only closes the edit.
  await questionItem(page, "Why?").getByRole("button", { name: "Edit" }).click();
  await page.keyboard.press("Escape");
  await expect(share.getByRole("button", { name: "Save" })).toHaveCount(0);
  await expect(share).toBeVisible();
  answers.accept = true;
  const before = said.length;
  await share.getByRole("button", { name: "Close", exact: true }).click();
  await expect(share).toHaveCount(0);
  expect(said).toHaveLength(before + 1);
});

test("writes, answers and reads by keyboard alone", async ({ browser, page, request }) => {
  const book = await newBook(request, "A short chapter.");
  const link = await newLink(request, book);
  const share = await openShare(page, book);
  /** Tab until the control has focus, as someone without a pointer would. */
  const tabTo = async (on: Page, name: string, role: "button" | "textbox" | "combobox" = "button") => {
    for (let i = 0; i < 60; i++) {
      await on.keyboard.press("Tab");
      if (await on.getByRole(role, { name, exact: true }).and(on.locator(":focus")).count()) return;
    }
    throw new Error(`Tab never reached ${name}`);
  };
  await tabTo(page, "Questions (0)");
  await page.keyboard.press("Enter");
  await expect(share.getByLabel("New question")).toBeVisible();
  await tabTo(page, "New question", "textbox");
  await page.keyboard.type("Was it short?");
  await tabTo(page, "Ask after", "combobox");
  await page.keyboard.press("ArrowDown");
  await tabTo(page, "Add question");
  await page.keyboard.press("Enter");
  await expect(questionItem(page, "Was it short?")).toContainText("After “Chapter 1”");
  // Ready for the next one.
  await expect(share.getByLabel("New question")).toBeFocused();

  const other = await reader(browser, link);
  await tabTo(other, "Was it short?", "textbox");
  await other.keyboard.type("Very.");
  await other.keyboard.press("Tab");
  // The floating "I stopped here" doesn't cover what has focus.
  const [button, stop] = [await other.locator(":focus").boundingBox(), await other.getByRole("button", { name: "I stopped here" }).boundingBox()];
  expect(button!.y + button!.height <= stop!.y || button!.x + button!.width <= stop!.x).toBe(true);
  await other.keyboard.press("Enter");
  await expect(form(other, "Was it short?")).toContainText("Sent to the author.");
  await expect(form(other, "Was it short?").getByRole("button")).toBeFocused();

  await page.reload();
  await openShare(page, book);
  await tabTo(page, "Questions (1)");
  await page.keyboard.press("Enter");
  await expect(share.locator(".share-answer")).toContainText("Very.");
  await tabTo(page, "Move");
  await page.keyboard.press("Enter");
  await expect(share.getByLabel("Ask after").first()).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await tabTo(page, "Save");
  await page.keyboard.press("Enter");
  await expect(questionItem(page, "Was it short?")).toContainText("The end of the book");
  await expect(share.getByRole("button", { name: "Move", exact: true })).toBeFocused();
  await tabTo(page, "Mark done");
  await page.keyboard.press("Enter");
  await expect(share.getByRole("button", { name: "Reopen" })).toBeFocused();
});

test.describe("on a phone", () => {
  const viewport = { width: 390, height: 844 };
  test.use({ viewport });

  test("fits long words and long answers, one below another", async ({ browser, page, request }) => {
    const book = await newBook(request, "A short chapter.");
    const link = await newLink(request, book);
    const id = await ask(request, link, book.chapters[0], `Did ${"unbroken".repeat(30)} work?`);
    await answer(request, link, id, "word ".repeat(399) + "end", "N".repeat(80));
    await answer(request, link, id, "x".repeat(2000));
    const phone = await reader(browser, link, { viewport });
    await noSideways(phone, ".public-share");
    const answerBox = asks(phone).locator(".public-question textarea");
    await answerBox.fill("y".repeat(300));
    await asks(phone).getByRole("button", { name: "Send answer" }).click();
    await expect(asks(phone)).toContainText("Sent to the author.");
    await noSideways(phone, ".public-share");

    const share = await openShare(page, book);
    await share.getByRole("button", { name: "Questions (1)" }).click();
    const cards = share.locator(".share-answer");
    await expect(cards).toHaveCount(3);
    await noSideways(page, ".share-dialog-body");
    const boxes = await Promise.all([0, 1, 2].map(async (i) => (await cards.nth(i).boundingBox())!));
    for (const [i, rect] of boxes.entries()) {
      expect(rect.x + rect.width).toBeLessThanOrEqual(viewport.width);
      if (i) expect(rect.y).toBeGreaterThanOrEqual(boxes[i - 1].y + boxes[i - 1].height);
    }
    await share.getByRole("button", { name: "By reader" }).click();
    await expect(share.locator(".share-readers h4")).toHaveCount(3);
    await noSideways(page, ".share-dialog-body");

    await share.getByRole("button", { name: "Close sharing" }).click();
    await openRevisionPass(page, book);
    await expect(page.locator(".revision-pass-item")).toHaveCount(3);
    const pass = (await page.locator(".revision-pass-items").boundingBox())!;
    for (const part of await page.locator(".revision-pass-item-copy, .revision-pass-item-actions").all()) {
      const rect = (await part.boundingBox())!;
      expect(rect.x + rect.width).toBeLessThanOrEqual(pass.x + pass.width);
    }
    await noSideways(page, ".revision-pass");
  });
});

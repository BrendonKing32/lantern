// Writing in a chapter on a phone (docs/design/phone-writing.md, step 1): read first, Edit and
// Done, the literal markdown while writing, and the same save path as everywhere else.
import { expect, test, type Page } from "@playwright/test";
import { API, newChapter, openChapter, saveState, serverChapter, typeAtEnd } from "./lantern";

const PHONE = { width: 390, height: 844 };
const TEXT = "# The ford\n\nShe said *quietly*, [[Mara]] — «ça va?»\n\n***\n\nNext **scene**.";

const editButton = (page: Page) => page.locator(".desk-bar").getByRole("button", { name: "Edit", exact: true });
const doneButton = (page: Page) => page.locator(".desk-bar").getByRole("button", { name: "Done", exact: true });

/** Paste as the system clipboard would, without needing clipboard permissions. */
async function paste(page: Page, text: string) {
  await page.locator(".cm-content").evaluate((element, pasted) => {
    const data = new DataTransfer();
    data.setData("text/plain", pasted);
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);
}

test.describe("on a phone", () => {
  test.use({ viewport: PHONE });

  test("opens for reading, writes the literal text and keeps the selection and undo across Edit and Done", async ({ page, request }) => {
    const chapter = await newChapter(request, TEXT);
    const editor = await openChapter(page, chapter);

    // Reading: styled, read-only and without the keyboard.
    await expect(editButton(page)).toBeVisible();
    await expect(editor).toHaveAttribute("aria-readonly", "true");
    await expect(editor).not.toBeFocused();
    await expect(page.locator(".cm-plain-text")).toHaveCount(0);
    await expect(page.locator(".cm-prose-heading-1")).toHaveCount(1);
    await expect(page.locator(".cm-wikilink")).toHaveCount(1);

    // Edit: the literal characters, editable, still without the keyboard until the writer taps the text.
    await editButton(page).click();
    await expect(doneButton(page)).toBeVisible();
    await expect(editor).toHaveAttribute("contenteditable", "true");
    await expect(editor).not.toBeFocused();
    await expect(page.locator(".cm-plain-text")).toHaveCount(1);
    await expect(page.locator(".cm-prose-heading-1, .cm-prose-scene-break, .cm-wikilink, .cm-note-gutter")).toHaveCount(0);
    await expect(editor.locator(".cm-line")).toHaveText(TEXT.split("\n"));
    expect((await serverChapter(request, chapter.chapterId)).content).toBe(TEXT);

    await editor.click();
    await expect(editor).toBeFocused();
    await page.keyboard.press("Control+End");
    await paste(page, "\nLine one\nLine two");
    await page.keyboard.type(" The end.");
    await expect(saveState(page)).toHaveText("Saved");
    const written = `${TEXT}\nLine one\nLine two The end.`;
    expect((await serverChapter(request, chapter.chapterId)).content).toBe(written);

    // Select "end.", then Done and Edit again: the selection and undo history survive.
    for (let i = 0; i < 4; i++) await page.keyboard.press("Shift+ArrowLeft");
    await doneButton(page).click();
    await expect(editor).not.toBeFocused();
    await expect(editor).toHaveAttribute("aria-readonly", "true");
    await expect(page.locator(".cm-wikilink")).toHaveCount(1);
    await expect(editor.locator(".cm-line").last()).toHaveText("Line two The end.");

    await editButton(page).click();
    await editor.focus();
    await page.keyboard.type("close.");
    await expect(editor.locator(".cm-line").last()).toHaveText("Line two The close.");
    await page.keyboard.press("ControlOrMeta+z");
    await expect(editor.locator(".cm-line").last()).toHaveText("Line two The end.");
    await expect(saveState(page)).toHaveText("Saved");
    expect((await serverChapter(request, chapter.chapterId)).content).toBe(written);
  });

  test("keeps the desk bar in reach over a panel, and Edit closes the panel without losing writing", async ({ page, request }) => {
    const chapter = await newChapter(request, "First chapter.");
    const second = await (await request.post(`${API}/api/projects/${chapter.projectId}/chapters`, { data: { title: "The crossing" } })).json();
    const editor = await openChapter(page, chapter);
    const more = page.locator(".desk-more > summary", { hasText: "More" });
    const openHistory = async () => {
      await more.click();
      await page.locator(".desk-more-menu").getByRole("button", { name: "History", exact: true }).click();
      await expect(page.locator(".history")).toHaveCount(1);
    };

    // Write, then open History from More: it fills the screen below the desk bar, not over it.
    await editButton(page).click();
    await typeAtEnd(page, " Then more.");
    await openHistory();
    const bar = await page.locator(".desk-bar").boundingBox();
    const panel = await page.locator(".history").boundingBox();
    expect(Math.abs(panel!.y - (bar!.y + bar!.height))).toBeLessThanOrEqual(1);
    expect(panel!.width).toBe(PHONE.width);

    // Done and Edit work over the open panel; Edit closes it and the unsaved sentence is intact.
    await doneButton(page).click();
    await expect(page.locator(".history")).toHaveCount(1);
    await expect(editor).toHaveAttribute("aria-readonly", "true");
    // More's menu opens above the panel, not behind it.
    await more.click();
    await page.locator(".desk-more-menu").getByRole("button", { name: "History", exact: true }).click({ trial: true });
    await more.click();
    await editButton(page).click();
    await expect(page.locator(".history")).toHaveCount(0);
    await expect(doneButton(page)).toBeVisible();
    await expect(editor).toHaveAttribute("contenteditable", "true");
    await expect(editor).not.toBeFocused();
    await expect(editor.locator(".cm-line")).toHaveText(["First chapter. Then more."]);
    await expect(saveState(page)).toHaveText("Saved");

    // Chapters stays in reach too, and the drawer still covers the bar.
    await openHistory();
    await page.getByRole("button", { name: "Chapters", exact: true }).click();
    await page.locator("#novel-sidebar").getByText("The crossing").click();
    await expect(page).toHaveURL(new RegExp(`${second.id}$`));
    await expect(saveState(page)).toHaveText("Saved");
    await expect(editButton(page)).toBeVisible();
    await expect(editor).toHaveAttribute("aria-readonly", "true");
    await expect(editor).not.toBeFocused();
    expect((await serverChapter(request, chapter.chapterId)).content).toBe("First chapter. Then more.");
  });

  test("goes back to the normal presentation above the phone breakpoint and to writing below it", async ({ page, request }) => {
    const chapter = await newChapter(request, TEXT);
    const editor = await openChapter(page, chapter);
    await editButton(page).click();
    await typeAtEnd(page, " Turned.");

    await page.setViewportSize({ width: 1300, height: 800 });
    await expect(page.locator(".cm-plain-text")).toHaveCount(0);
    await expect(page.locator(".cm-wikilink")).toHaveCount(1);
    await expect(editor).toHaveAttribute("contenteditable", "true");
    await expect(editButton(page)).toHaveCount(0);
    await expect(editor.locator(".cm-line").last()).toHaveText("Next **scene**. Turned.");
    // History beside the text in landscape closes on turning back: writing on a phone starts with nothing over it.
    await page.locator(".desk-more > summary", { hasText: "Tools" }).click();
    await page.locator(".desk-more-menu").getByRole("button", { name: "History", exact: true }).click();
    await expect(page.locator(".history")).toHaveCount(1);

    await page.setViewportSize(PHONE);
    await expect(doneButton(page)).toBeVisible();
    await expect(page.locator(".history")).toHaveCount(0);
    await expect(page.locator(".cm-plain-text")).toHaveCount(1);
    await expect(saveState(page)).toHaveText("Saved");
    expect((await serverChapter(request, chapter.chapterId)).content).toBe(`${TEXT} Turned.`);
  });

  test("keeps writing done offline through Done and a reload, then saves it on reconnecting", async ({ page, request }) => {
    const chapter = await newChapter(request, "It was a dark night.");
    const editor = await openChapter(page, chapter);
    await editButton(page).click();

    await page.route("**/api/**", (route) => route.abort("internetdisconnected"));
    await typeAtEnd(page, " Written on the bus.");
    await expect(saveState(page)).toHaveText("Offline, kept on this device");
    await doneButton(page).click();
    await expect(saveState(page)).toHaveText("Offline, kept on this device");

    await page.reload();
    await expect(editor).toContainText("It was a dark night. Written on the bus.");
    await expect(editButton(page)).toBeVisible();
    await expect(saveState(page)).toHaveText("Offline, kept on this device");
    expect(await serverChapter(request, chapter.chapterId)).toMatchObject({ content: "It was a dark night.", version: 1 });

    await page.unroute("**/api/**");
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(saveState(page)).toHaveText("Saved", { timeout: 15_000 });
    expect(await serverChapter(request, chapter.chapterId)).toMatchObject({
      content: "It was a dark night. Written on the bus.",
      version: 2,
    });
  });

  test("leads to the version choice from the status and keeps it through Done", async ({ browser, request }) => {
    const chapter = await newChapter(request, "It was a dark night.");
    const desk = await (await browser.newContext({ viewport: PHONE })).newPage();
    const phone = await (await browser.newContext({ viewport: PHONE })).newPage();
    await openChapter(desk, chapter);
    await openChapter(phone, chapter);

    await editButton(desk).click();
    await typeAtEnd(desk, " From the desk.");
    await expect(saveState(desk)).toHaveText("Saved");
    await editButton(phone).click();
    await typeAtEnd(phone, " From the phone.");

    const status = phone.locator(".desk-status").getByRole("button", { name: "Choose a version" });
    await expect(status).toBeVisible();
    await doneButton(phone).click();
    await expect(phone.getByRole("alert")).toContainText("This chapter was saved somewhere else");
    await expect(status).toBeVisible();
    expect((await serverChapter(request, chapter.chapterId)).content).toBe("It was a dark night. From the desk.");

    await status.click();
    const keep = phone.getByRole("button", { name: "Keep what's on this screen" });
    const theirs = phone.getByRole("button", { name: "Switch to the other version" });
    await expect(keep).toBeFocused();
    for (const choice of [keep, theirs, status]) expect((await choice.boundingBox())!.height).toBeGreaterThanOrEqual(44);

    await phone.keyboard.press("Tab");
    await expect(theirs).toBeFocused();
    await phone.keyboard.press("Enter");
    await expect(saveState(phone)).toHaveText("Saved");
    await expect(phone.locator(".cm-content .cm-line")).toHaveText(["It was a dark night. From the desk."]);
    expect((await serverChapter(request, chapter.chapterId)).content).toBe("It was a dark night. From the desk.");
  });

  test("shows signed-out and draft storage failures in both modes", async ({ page, request }) => {
    const chapter = await newChapter(request, "It was a dark night.");
    await openChapter(page, chapter);
    await editButton(page).click();

    await page.route(`**/api/chapters/${chapter.chapterId}`, (route) =>
      route.request().method() === "PUT" ? route.fulfill({ status: 401, json: { error: "Signed out" } }) : route.continue());
    await typeAtEnd(page, " Signed out here.");
    await expect(saveState(page)).toHaveText("Signed out, reload to sign in");
    await doneButton(page).click();
    await expect(saveState(page)).toHaveText("Signed out, reload to sign in");

    // Drafts can no longer be kept on this device, and the server can't be reached either.
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<typeof put>) {
        if (this.name === "drafts") throw new DOMException("The disk is full.", "QuotaExceededError");
        return put.apply(this, args);
      };
    });
    await page.unroute(`**/api/chapters/${chapter.chapterId}`);
    await page.route(`**/api/chapters/${chapter.chapterId}`, (route) =>
      route.request().method() === "PUT" ? route.abort("internetdisconnected") : route.continue());
    await editButton(page).click();
    await typeAtEnd(page, " Nowhere to keep it.");
    await expect(saveState(page)).toContainText("Not saved");
    await doneButton(page).click();
    await expect(saveState(page)).toContainText("Not saved");
    expect((await serverChapter(request, chapter.chapterId)).content).toBe("It was a dark night.");
  });

  test("keeps the status and the caret above the on-screen keyboard", async ({ page, request }) => {
    // Desktop Chromium has no on-screen keyboard: stand in for one by shrinking the visual viewport.
    await page.addInitScript(() => {
      const viewport = new EventTarget();
      let covered = 0;
      Object.defineProperties(viewport, {
        width: { get: () => window.innerWidth },
        height: { get: () => window.innerHeight - covered },
        offsetTop: { get: () => 0 },
        offsetLeft: { get: () => 0 },
        pageTop: { get: () => window.scrollY },
        pageLeft: { get: () => window.scrollX },
        scale: { get: () => 1 },
      });
      Object.defineProperty(window, "visualViewport", { get: () => viewport, configurable: true });
      (window as unknown as { keyboard: (h: number) => void }).keyboard = (height) => {
        covered = height;
        viewport.dispatchEvent(new Event("resize"));
      };
    });
    const lines = Array.from({ length: 40 }, (_, i) => `Line ${i + 1} of the long chapter.`).join("\n\n");
    const chapter = await newChapter(request, lines);
    const editor = await openChapter(page, chapter);
    await editButton(page).click();
    await editor.click();
    await page.evaluate(() => (window as unknown as { keyboard: (h: number) => void }).keyboard(336));
    await page.keyboard.press("Control+End");
    await page.keyboard.type(" Typed above the keyboard.");
    await page.keyboard.press("Enter");
    await page.keyboard.type("And a new line.");

    const visibleBottom = PHONE.height - 336;
    const status = (await page.locator(".desk-status").boundingBox())!;
    expect(status.y + status.height).toBeLessThanOrEqual(visibleBottom + 1);
    expect(status.y + status.height).toBeGreaterThan(visibleBottom - 4);
    const caret = await page.evaluate(() => {
      const selection = window.getSelection()!;
      return selection.getRangeAt(0).getBoundingClientRect().bottom;
    });
    expect(caret).toBeLessThanOrEqual(status.y);
    await expect(saveState(page)).toHaveText("Saved");

    // Keyboard down: the status returns to the foot of the screen.
    await page.evaluate(() => (window as unknown as { keyboard: (h: number) => void }).keyboard(0));
    await expect.poll(async () => {
      const lowered = (await page.locator(".desk-status").boundingBox())!;
      return lowered.y + lowered.height;
    }).toBeGreaterThan(PHONE.height - 4);
  });
});

test("keeps the styled, always-editable chapter at desktop widths", async ({ page, request }) => {
  const chapter = await newChapter(request, TEXT);
  const editor = await openChapter(page, chapter);
  await expect(editButton(page)).toHaveCount(0);
  await expect(editor).toHaveAttribute("contenteditable", "true");
  await expect(page.locator(".cm-plain-text")).toHaveCount(0);
  await expect(page.locator(".cm-prose-heading-1")).toHaveCount(1);
  await expect(page.locator(".cm-wikilink")).toHaveCount(1);
  await expect(page.locator(".desk-status .save-state")).toHaveCount(1);
  expect(await page.locator(".desk-status").evaluate((el) => getComputedStyle(el).bottom)).toBe("0px");
});

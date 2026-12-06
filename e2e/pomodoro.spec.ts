import { expect, test } from "@playwright/test";
import { newChapter, openChapter } from "./lantern";

test("runs a focus session, keeps it through reload and waits before starting a break", async ({ page, request }) => {
  const chapter = await newChapter(request, "Quiet night.");
  await openChapter(page, chapter);
  await page.getByText("Tools", { exact: true }).click();
  await page.getByRole("button", { name: "Pomodoro timer" }).click();
  let timer = page.getByRole("region", { name: "Pomodoro timer" });
  await timer.getByText("Durations").click();
  await timer.getByRole("combobox", { name: "Focus", exact: true }).selectOption("1");
  await expect(timer).toContainText("Focus · 1:00");
  await timer.getByRole("button", { name: "Start" }).click();
  await timer.getByRole("button", { name: "Pause" }).click();
  await expect(timer.getByRole("button", { name: "Resume" })).toBeVisible();
  await timer.getByRole("button", { name: "Resume" }).click();
  await timer.getByRole("button", { name: "Close" }).click();
  await expect(page.getByRole("button", { name: /^Focus [01]:/ })).toBeVisible();
  await page.evaluate(() => {
    const key = "lantern:pomodoro:timer";
    const timer = JSON.parse(sessionStorage.getItem(key)!);
    timer.deadline = Date.now() - 1;
    sessionStorage.setItem(key, JSON.stringify(timer));
  });
  await page.reload();
  await expect(page.getByRole("button", { name: "Focus finished" })).toBeVisible();
  await page.getByRole("button", { name: "Focus finished" }).click();
  timer = page.getByRole("region", { name: "Pomodoro timer" });
  await expect(timer).toContainText("Focus finished.");
  await timer.getByRole("button", { name: "Next interval" }).click();
  await expect(timer).toContainText("Short break · 5:00");
  await expect(timer.getByRole("button", { name: "Start" })).toBeVisible();
  await timer.getByRole("button", { name: "Reset" }).click();
  await expect(timer).toContainText("Focus · 1:00");
  await page.keyboard.press("Escape");
  await expect(timer).toBeHidden();
});

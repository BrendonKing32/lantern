import { expect, test } from "@playwright/test";

test("locks Lantern behind a passcode until it's typed, across a reload", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Lantern" })).toBeVisible();

  // With no passcode yet, Lock asks for one first.
  await page.getByRole("button", { name: "Lock", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "Lock settings" });
  await expect(settings.getByText("Set a passcode first.")).toBeVisible();
  await settings.getByLabel("Passcode", { exact: true }).fill("lamp oil");
  await settings.getByLabel("Passcode again").fill("lamp oil");
  await settings.getByRole("button", { name: "Save and lock" }).click();

  const lockScreen = page.getByRole("dialog", { name: "Lantern is locked" });
  await expect(lockScreen).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(lockScreen).toBeVisible();

  await page.reload();
  await expect(lockScreen).toBeVisible();
  await lockScreen.getByLabel("Passcode").fill("wrong");
  await lockScreen.getByRole("button", { name: "Unlock" }).click();
  await expect(lockScreen.getByRole("alert")).toHaveText("That passcode isn't right. Try again.");

  await lockScreen.getByLabel("Passcode").fill("lamp oil");
  await lockScreen.getByRole("button", { name: "Unlock" }).click();
  await expect(lockScreen).toBeHidden();

  // Once set, the shortcut locks straight away.
  await page.keyboard.press("Control+Alt+L");
  await expect(lockScreen).toBeVisible();
});

test("clears a forgotten passcode once a request gets through after signing in again", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Lock", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "Lock settings" });
  await settings.getByLabel("Passcode", { exact: true }).fill("1234");
  await settings.getByLabel("Passcode again").fill("1234");
  await settings.getByRole("button", { name: "Save and lock" }).click();
  await expect(page.getByRole("dialog", { name: "Lantern is locked" })).toBeVisible();

  // What Forgot your passcode? leaves behind before it signs out of Cloudflare Access.
  await page.evaluate(() => localStorage.setItem("lantern:lock:reset", "1"));
  await page.reload();

  await expect(page.getByRole("dialog", { name: "Lantern is locked" })).toBeHidden();
  await expect(page.getByRole("dialog", { name: "Lock settings" }).getByText("the old passcode is gone")).toBeVisible();
});

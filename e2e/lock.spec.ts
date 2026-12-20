import { expect, test } from "@playwright/test";

// The passcode covers every device, so these run on their own after the other tests (see playwright.config.ts),
// one at a time.
test.describe.configure({ mode: "serial" });

test("locks Lantern behind a passcode the Worker checks, across a reload", async ({ page }) => {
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
  // The shelf is unloaded, not just covered.
  await expect(page.getByRole("heading", { name: "Lantern", exact: true })).toHaveCount(0);

  // Getting past the cover doesn't help: the Worker refuses this browser's requests.
  await expect.poll(async () => (await page.request.get("/api/projects")).status()).toBe(403);
  expect(await (await page.request.get("/api/projects")).json()).toMatchObject({ code: "locked" });

  await page.reload();
  await expect(lockScreen).toBeVisible();
  await lockScreen.getByLabel("Passcode").fill("wrong");
  await lockScreen.getByRole("button", { name: "Unlock" }).click();
  await expect(lockScreen.getByRole("alert")).toHaveText("That passcode isn't right. Try again.");

  await lockScreen.getByLabel("Passcode").fill("lamp oil");
  await lockScreen.getByRole("button", { name: "Unlock" }).click();
  await expect(lockScreen).toBeHidden();
  expect((await page.request.get("/api/projects")).status()).toBe(200);

  // Once set, the shortcut locks straight away.
  await page.keyboard.press("Control+Alt+L");
  await expect(lockScreen).toBeVisible();
  await lockScreen.getByLabel("Passcode").fill("lamp oil");
  await lockScreen.getByRole("button", { name: "Unlock" }).click();
  await expect(lockScreen).toBeHidden();

  // Removing it needs the passcode, and leaves the rest of the tests unlocked.
  await page.getByRole("button", { name: "Lock settings" }).click();
  await settings.getByLabel("Current passcode").fill("lamp oil");
  await settings.getByRole("button", { name: "Remove passcode" }).click();
  await expect(settings).toBeHidden();
  await page.getByRole("button", { name: "Lock", exact: true }).click();
  await expect(settings.getByText("Set a passcode first.")).toBeVisible();
});

test("unlocks a phone with a number PIN on the lock screen's keypad", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.getByRole("button", { name: "Lock settings" }).click();
  const settings = page.getByRole("dialog", { name: "Lock settings" });
  await settings.getByLabel("Unlock with").selectOption("pin");
  await settings.getByLabel("PIN", { exact: true }).fill("1234a6");
  await settings.getByLabel("PIN again").fill("1234a6");
  await settings.getByRole("button", { name: "Save and lock" }).click();
  await expect(settings.getByRole("alert")).toHaveText("A PIN uses only the numbers 0 to 9.");
  await settings.getByLabel("PIN", { exact: true }).fill("2468");
  await settings.getByLabel("PIN again").fill("2468");
  await settings.getByRole("button", { name: "Save and lock" }).click();
  await expect(settings.getByRole("alert")).toHaveText("Use at least 6 digits for the PIN.");
  await settings.getByLabel("PIN", { exact: true }).fill("246810");
  await settings.getByLabel("PIN again").fill("246810");
  await settings.getByRole("button", { name: "Save and lock" }).click();

  const lockScreen = page.getByRole("dialog", { name: "Lantern is locked" });
  await expect(lockScreen).toBeVisible();
  const pin = lockScreen.getByLabel("PIN");
  // The keypad types the PIN; the phone's own keyboard stays away.
  await expect(pin).toHaveAttribute("inputmode", "none");
  const key = (name: string) => lockScreen.getByRole("button", { name, exact: true });
  await expect(key("Unlock")).toBeDisabled();

  for (const d of "246817") await key(d).click();
  await key("Delete").click();
  await key("9").click();
  await expect(pin).toHaveValue("246819");
  await key("Unlock").click();
  await expect(lockScreen.getByRole("alert")).toHaveText("That PIN isn't right. Try again.");
  await expect(pin).toHaveValue("");

  // A keyboard still types it, through a reload too.
  await page.reload();
  await expect(lockScreen).toBeVisible();
  await key("2").click();
  await page.keyboard.type("46810");
  await expect(pin).toHaveValue("246810");
  await page.keyboard.press("Enter");
  await expect(lockScreen).toBeHidden();
  expect((await page.request.get("/api/projects")).status()).toBe(200);

  // Removing it leaves the rest of the tests unlocked.
  await page.getByRole("button", { name: "Lock settings" }).click();
  await settings.getByLabel("Current PIN").fill("246810");
  await settings.getByRole("button", { name: "Remove PIN" }).click();
  await expect(settings).toBeHidden();
});

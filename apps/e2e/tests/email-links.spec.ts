import { expect, test } from "@playwright/test";

// Filtered by text: Next adds its own empty role="alert" route announcer to every page.

// Email links open without a session, and only act on a click (a mail scanner opening the link changes nothing).
test("the confirmation link page works signed out, and explains a bad link", async ({ page }) => {
  await page.goto("/verify-email");
  await expect(page.getByRole("heading", { name: "Confirm your email" })).toBeVisible();
  await expect(page.getByRole("alert").filter({ hasText: "needs the link from the email" })).toBeVisible();

  await page.goto(`/verify-email#token=${"A".repeat(43)}`);
  await page.getByRole("button", { name: "Confirm my email" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "expired or was already used" })).toBeVisible();
});

test("the unlock link page works signed out", async ({ page }) => {
  await page.goto(`/unlock#token=${"B".repeat(43)}`);
  await expect(page.getByRole("heading", { name: "Unlock your account" })).toBeVisible();
  await page.getByRole("button", { name: "Unlock my account" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "expired or was already used" })).toBeVisible();
});

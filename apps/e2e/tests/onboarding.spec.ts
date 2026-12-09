import { PASSWORD, expect, test, uniqueEmail } from "./support";

test("a visitor is sent to sign-in", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/sign-in$/);
});

test("sign-up refuses a short password, then onboarding leads to the app", async ({ page }) => {
  await page.goto("/sign-up");
  await page.locator("input[name=fullName]").fill("Hadi");
  await page.locator("input[name=email]").fill(uniqueEmail("onboarding"));
  await page.locator("input[name=password]").fill("short");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByText("Use at least 12 characters")).toBeVisible();

  await page.locator("input[name=password]").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/onboarding$/);

  await page.locator("label", { hasText: "SASU" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page).toHaveURL(/\/onboarding\/details/);
  await page.getByLabel("Legal name").fill("Studio Hadi");
  await page.getByLabel("SIREN").fill("100 000 009");
  await page.getByLabel("Share capital (€)").fill("1 000");
  await page.getByRole("button", { name: "Continue" }).click();

  await expect(page).toHaveURL(/\/invoices/);
  await expect(page.getByRole("heading", { name: "Your first invoice is a minute away" })).toBeVisible();
  // Details left empty are listed, without blocking.
  await expect(page.getByRole("status")).toContainText("RCS city");
});

test("a country that isn't ready yet opens its coming-soon page", async ({ page }) => {
  await page.goto("/sign-up");
  await page.locator("input[name=fullName]").fill("Hadi");
  await page.locator("input[name=email]").fill(uniqueEmail("soon"));
  await page.locator("input[name=password]").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/onboarding$/);
  await page.getByRole("link", { name: /Belgique/ }).click();
  await expect(page).toHaveURL(/\/onboarding\/soon\/be$/);
  // It stays there: no company yet, and the page doesn't need one.
  await expect(page.getByRole("heading", { name: "Belgium is coming" })).toBeVisible();
  await page.getByRole("link", { name: "← Choose another country" }).click();
  await expect(page).toHaveURL(/\/onboarding$/);
});

test("after sign-out, Back does not show the workspace", async ({ page }) => {
  await page.goto("/sign-up");
  await page.locator("input[name=fullName]").fill("Hadi");
  await page.locator("input[name=email]").fill(uniqueEmail("signout"));
  await page.locator("input[name=password]").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await page.locator("label", { hasText: "Micro-entrepreneur" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByLabel("Legal name").fill("Hadi Conseil");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page).toHaveURL(/\/invoices/);
  // A client-side move first, so the history holds a workspace page that Back could return to.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Clients" }).click();
  await expect(page).toHaveURL(/\/clients$/);

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/sign-in$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/sign-in$/);
  await expect(page.getByText("Hadi Conseil")).toBeHidden();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeHidden();
  await page.goto("/clients");
  await expect(page).toHaveURL(/\/sign-in$/);
});

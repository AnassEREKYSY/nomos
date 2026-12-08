import { addClient, completeProfile, expect, failOnConsoleErrors, signUpWithCompany, test } from "./support";

test("starts a SASU from a micro-entrepreneur, with its clients, and switches between both", async ({
  page,
  baseURL,
}) => {
  const noErrors = failOnConsoleErrors(page);
  const companyId = await signUpWithCompany(page, baseURL, {
    legalFormCode: "micro",
    legalName: "Atelier Solo",
  });
  await completeProfile(page, baseURL, companyId);
  await addClient(page, baseURL, companyId, "Atelier Martin");

  await page.goto("/settings/structure");
  await page.getByRole("link", { name: "Start a new company →" }).click();
  await expect(page.getByRole("heading", { name: "Start a new company" })).toBeVisible();
  await page.getByLabel("Company type").selectOption("sasu");
  await page.getByLabel("Legal name").fill("Atelier Solo SASU");
  await page.getByLabel("SIREN").fill("732 829 320");
  await page.getByLabel("RCS city").fill("Lyon");
  await page.getByLabel("Share capital").fill("1 000");
  await page.getByRole("button", { name: "Create the new company" }).click();

  // Lands on the new company's details.
  await expect(page).toHaveURL(/\/settings\/company$/);
  const switcher = page.getByRole("button", { name: /Switch company$/ });
  await expect(switcher).toContainText("Atelier Solo SASU");
  await page.goto("/clients");
  await expect(page.getByText("Atelier Martin")).toBeVisible();

  // Back to the micro-entrepreneur: its own company, untouched.
  await switcher.click();
  await page.getByRole("button", { name: /^Studio E2E/ }).click();
  await expect(page).toHaveURL(/\/home$/);
  await expect(page.getByRole("button", { name: /Switch company$/ })).toContainText("Micro-entrepreneur");
  noErrors();
});

test("refuses the same SIREN for a new company", async ({ page, baseURL }) => {
  const companyId = await signUpWithCompany(page, baseURL, { legalFormCode: "micro" });
  await completeProfile(page, baseURL, companyId);
  await page.goto("/settings/structure/new-company");
  await page.getByLabel("SIREN").fill("100000009");
  await page.getByLabel("RCS city").fill("Paris");
  await page.getByRole("button", { name: "Create the new company" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "own SIREN" })).toBeVisible();
});

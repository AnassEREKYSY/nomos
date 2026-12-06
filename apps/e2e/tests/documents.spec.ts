import { addClient, completeProfile, expect, failOnConsoleErrors, signUpWithCompany, test } from "./support";

test("drafts an invoice with a live preview, is told what is missing, then issues it", async ({
  page,
  baseURL,
}) => {
  const noErrors = failOnConsoleErrors(page);
  const companyId = await signUpWithCompany(page, baseURL);
  await addClient(page, baseURL, companyId, "Atelier Martin SARL");

  await page.goto("/invoices");
  await page.getByRole("button", { name: "Create an invoice" }).click();
  await page.getByRole("button", { name: /Atelier Martin SARL/ }).click();
  await expect(page.getByRole("heading", { name: "Draft invoice" })).toBeVisible();

  await page.getByRole("button", { name: "+ Add a line" }).click();
  await page.getByLabel("Line 1 description").fill("Website design");
  await page.getByLabel("Line 1 unit price").fill("1 250");
  await page.getByRole("button", { name: "+ Add a line" }).click();
  await page.getByLabel("Line 2 description").fill("Technical book");
  await page.getByLabel("Line 2 unit price").fill("42,50");
  await page.getByLabel("Line 2 VAT rate").selectOption({ label: "5,5 %" });

  // The preview computes like the API: VAT per rate, 2,34 € on 42,50 € at 5,5 %.
  const preview = page.getByLabel("Document preview");
  await expect(preview).toContainText("2,34");
  await expect(preview).toContainText("1 544,84");
  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();

  // The company has no SIREN yet: issuing is refused, with a way to fix it.
  await page.getByRole("button", { name: "Issue invoice" }).click();
  const alert = page.getByRole("alert").filter({ hasText: "Some details are missing" });
  await expect(alert).toContainText("Some details are missing");
  await expect(alert.getByRole("link", { name: "Complete them in Company details →" })).toBeVisible();

  await completeProfile(page, baseURL, companyId);
  await page.getByRole("button", { name: "Issue invoice" }).click();
  await expect(page.getByRole("heading", { name: /Facture F-\d{4}-00001/ })).toBeVisible();
  await expect(page.getByRole("link", { name: "Download PDF" })).toBeVisible();

  // The list shows it with its number and amount.
  await page.getByRole("link", { name: "← Invoices" }).click();
  const row = page.locator("tbody tr").first();
  await expect(row).toContainText(/F-\d{4}-00001/);
  await expect(row).toContainText("1 544,84");
  noErrors();
});

test("downloads the PDF of an issued invoice and corrects it with a credit note", async ({
  page,
  baseURL,
}) => {
  const companyId = await signUpWithCompany(page, baseURL);
  await completeProfile(page, baseURL, companyId);
  await addClient(page, baseURL, companyId, "Atelier Martin SARL");
  await page.goto("/invoices");
  await page.getByRole("button", { name: "Create an invoice" }).click();
  await page.getByRole("button", { name: /Atelier Martin SARL/ }).click();
  await page.getByRole("button", { name: "+ Add a line" }).click();
  await page.getByLabel("Line 1 description").fill("Consulting");
  await page.getByLabel("Line 1 unit price").fill("500");
  await page.getByRole("button", { name: "Issue invoice" }).click();
  await expect(page.getByRole("heading", { name: /Facture F-/ })).toBeVisible();

  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download PDF" }).click();
  expect((await download).suggestedFilename()).toMatch(/^F-\d{4}-00001\.pdf$/);

  await page.getByRole("button", { name: "Create a credit note" }).click();
  await expect(page.getByRole("heading", { name: "Draft credit note" })).toBeVisible();
  await expect(page.getByText(/Same client as invoice F-/)).toBeVisible();
  await page.getByRole("button", { name: "Issue credit note" }).click();
  await expect(page.getByRole("heading", { name: /Avoir AV-\d{4}-00001/ })).toBeVisible();

  // The invoice is now fully credited: cancelled, with nothing left to credit.
  await page.getByRole("link", { name: /Corrects invoice F-/ }).click();
  await expect(page.getByText("Cancelled")).toBeVisible();
  await expect(page.getByRole("button", { name: /credit/i })).toHaveCount(0);
});

test("sends a quote, records the client's yes and turns it into an invoice", async ({ page, baseURL }) => {
  const noErrors = failOnConsoleErrors(page);
  const companyId = await signUpWithCompany(page, baseURL);
  await completeProfile(page, baseURL, companyId);
  await addClient(page, baseURL, companyId, "Atelier Martin SARL");

  await page.goto("/quotes");
  await page.getByRole("button", { name: "Create a quote" }).click();
  await page.getByRole("button", { name: /Atelier Martin SARL/ }).click();
  await expect(page.getByRole("heading", { name: "Draft quote" })).toBeVisible();
  await page.getByRole("button", { name: "+ Add a line" }).click();
  await page.getByLabel("Line 1 description").fill("Brand identity");
  await page.getByLabel("Line 1 unit price").fill("2 400");
  await page.getByLabel("Valid for").selectOption({ label: "15 days" });
  await page.getByRole("button", { name: "Mark as sent" }).click();

  await expect(page.getByRole("heading", { name: /Devis D-\d{4}-00001/ })).toBeVisible();
  await expect(page.getByText("Sent", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Client accepted" }).click();
  await expect(page.getByText("Accepted", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Turn into an invoice" }).click();
  await expect(page.getByRole("heading", { name: "Draft invoice" })).toBeVisible();
  await expect(page.getByLabel("Line 1 description")).toHaveValue("Brand identity");
  noErrors();
});

test("keeps the company's legal details in settings", async ({ page, baseURL }) => {
  await signUpWithCompany(page, baseURL);
  await page.goto("/settings/company");
  await expect(page.getByText(/Needed before your first invoice/)).toBeVisible();
  await page.getByLabel("SIREN", { exact: true }).fill("100 000 009");
  await page.getByLabel("RCS city").fill("Paris");
  await page.getByLabel("VAT number").fill("FR12100000009");
  await page.getByLabel("Share capital").fill("1 000");
  await page.getByLabel("Address", { exact: true }).fill("12 rue des Arts");
  await page.getByLabel("Postal code").fill("75011");
  await page.getByLabel("City", { exact: true }).fill("Paris");
  await page.getByRole("button", { name: "Save details" }).click();
  await expect(page.getByText("Saved. New documents will use these details.")).toBeVisible();
  await expect(page.getByText(/Needed before your first invoice/)).toBeHidden();
  await page.reload();
  await expect(page.getByLabel("SIREN", { exact: true })).toHaveValue("100000009");
});

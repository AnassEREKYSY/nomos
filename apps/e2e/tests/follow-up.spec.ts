import {
  addClient,
  completeProfile,
  expect,
  failOnConsoleErrors,
  randomSiren,
  signUpWithCompany,
  test,
} from "./support";
import type { Page } from "@playwright/test";

/** Issues a 600 € invoice (500 € + VAT) for the given client, through the screens. */
async function issueInvoice(page: Page, client: string) {
  await page.goto("/invoices");
  await page
    .getByRole("button", { name: /Create an invoice|New invoice/ })
    .first()
    .click();
  await page.getByRole("button", { name: new RegExp(client) }).click();
  await expect(page.getByRole("heading", { name: "Draft invoice" })).toBeVisible();
  await page.getByRole("button", { name: "+ Add a line" }).click();
  await page.getByLabel("Line 1 description").fill("Consulting");
  await page.getByLabel("Line 1 unit price").fill("500");
  await page.getByRole("button", { name: "Issue invoice" }).click();
  await expect(page.getByRole("heading", { name: /Facture F-/ })).toBeVisible();
}

test("records a partial payment, reverses it with a reason, and keeps it in the list", async ({
  page,
  baseURL,
}) => {
  const noErrors = failOnConsoleErrors(page);
  const companyId = await signUpWithCompany(page, baseURL);
  await completeProfile(page, baseURL, companyId);
  await addClient(page, baseURL, companyId, "Atelier Martin SARL");
  await issueInvoice(page, "Atelier Martin SARL");

  await page.getByRole("button", { name: "Record a payment" }).click();
  // Pre-filled with what is owed; more than that is refused next to the field.
  await expect(page.getByLabel("Amount received")).toHaveValue("600,00");
  await page.getByLabel("Amount received").fill("700");
  await page.getByRole("button", { name: "Record payment" }).click();
  await expect(page.getByLabel("Amount received")).toHaveAccessibleDescription(/left to pay/);

  await page.getByLabel("Amount received").fill("250");
  await page.getByLabel("Reference").fill("VIR 1234");
  await page.getByRole("button", { name: "Record payment" }).click();
  const payments = page.getByRole("region", { name: "Payments" });
  await expect(payments).toContainText("350,00"); // still owed
  await expect(payments).toContainText("VIR 1234");
  await expect(page.getByText("Partly paid")).toBeVisible();

  await page.getByRole("button", { name: /Reverse the payment of 250,00/ }).click();
  await page.getByLabel("Why reverse this payment").fill("Transfer bounced");
  await page.getByRole("button", { name: "Reverse", exact: true }).click();
  await expect(payments).toContainText("Transfer bounced");
  await expect(payments).toContainText("600,00");
  await expect(page.getByRole("button", { name: /Reverse the payment/ })).toHaveCount(0);
  noErrors();
});

test("says so when the payment was reversed elsewhere, and shows the invoice as it is now", async ({
  page,
  baseURL,
}) => {
  const noErrors = failOnConsoleErrors(page);
  const companyId = await signUpWithCompany(page, baseURL);
  await completeProfile(page, baseURL, companyId);
  await addClient(page, baseURL, companyId, "Café Odéon");
  await issueInvoice(page, "Café Odéon");

  await page.getByRole("button", { name: "Record a payment" }).click();
  await page.getByLabel("Amount received").fill("100");
  await page.getByRole("button", { name: "Record payment" }).click();
  const payments = page.getByRole("region", { name: "Payments" });
  await expect(payments).toContainText("500,00"); // still owed
  await page.getByRole("button", { name: /Reverse the payment of 100,00/ }).click();
  await page.getByLabel("Why reverse this payment").fill("bounced cheque");

  // Meanwhile, in another tab, the same payment is reversed.
  const invoiceId = new URL(page.url()).pathname.split("/").pop();
  const base = `/api/v1/companies/${companyId}/invoices/${invoiceId}`;
  const headers = { origin: new URL(baseURL ?? "http://localhost:3000").origin };
  const invoice = (await (await page.request.get(base)).json()) as { payments: { id: string }[] };
  const elsewhere = await page.request.post(`${base}/payments/${invoice.payments[0]?.id}/reversal`, {
    headers,
    data: { reason: "Reversed from the other tab" },
  });
  expect(elsewhere.ok()).toBe(true);

  await page.getByRole("button", { name: "Reverse", exact: true }).click();
  await expect(payments.getByRole("alert")).toContainText("already reversed");
  await expect(payments).toContainText("Reversed from the other tab");
  await expect(payments).toContainText("600,00");
  await expect(page.getByRole("button", { name: /Reverse the payment/ })).toHaveCount(0);
  noErrors();
});

test("shows on the home page what came in, what is owed, and opens there", async ({ page, baseURL }) => {
  const noErrors = failOnConsoleErrors(page);
  const companyId = await signUpWithCompany(page, baseURL);
  await completeProfile(page, baseURL, companyId);
  await addClient(page, baseURL, companyId, "Maison Durand");
  await issueInvoice(page, "Maison Durand");
  await page.getByRole("button", { name: "Record a payment" }).click();
  await page.getByLabel("Amount received").fill("100");
  await page.getByRole("button", { name: "Record payment" }).click();
  await expect(page.getByRole("region", { name: "Payments" })).toContainText("500,00");

  await page.goto("/");
  await expect(page).toHaveURL(/\/home$/);
  const figures = page.getByRole("region", { name: "Key figures" });
  await expect(figures).toContainText("100,00"); // cash in
  await expect(figures).toContainText("500,00"); // invoiced before VAT, and still owed
  await expect(figures).toContainText("Nothing late");
  await expect(page.getByText("No invoice is past its due date.")).toBeVisible();
  noErrors();
});

test("turns reminders on with a schedule, and says when email isn't set up", async ({ page, baseURL }) => {
  const noErrors = failOnConsoleErrors(page);
  await signUpWithCompany(page, baseURL);
  await page.goto("/settings/reminders");
  await expect(page.getByText(/Email sending isn.t set up/)).toBeVisible();
  await page.getByLabel(/Send reminders automatically/).check();
  await page.getByRole("textbox").nth(1).fill("10");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Saved. Reminders are on.")).toBeVisible();
  await page.reload();
  await expect(page.getByLabel(/Send reminders automatically/)).toBeChecked();
  await expect(page.getByRole("textbox").nth(1)).toHaveValue("10");
  noErrors();
});

test("sends a reminder by hand and shows what happened to it", async ({ page, baseURL }) => {
  const companyId = await signUpWithCompany(page, baseURL);
  await completeProfile(page, baseURL, companyId);
  const headers = { origin: new URL(baseURL ?? "http://localhost:3000").origin };
  await page.request.post(`/api/v1/companies/${companyId}/clients`, {
    headers,
    data: {
      kind: "business",
      name: "Café Odéon",
      siren: randomSiren(),
      email: "hello@cafe-odeon.fr",
      addressLine1: "4 quai",
      postalCode: "69001",
      city: "Lyon",
    },
  });
  await issueInvoice(page, "Café Odéon");
  await page.getByRole("button", { name: "Send a reminder now" }).click();
  const reminders = page.getByRole("region", { name: "Reminders" });
  // No email provider on the test servers: recorded honestly as not sent, with the reason.
  await expect(reminders).toContainText(/Rappel : facture F-\d{4}-00001/);
  await expect(reminders).toContainText("to hello@cafe-odeon.fr");
  await expect(reminders).toContainText("Not sent");
  await expect(reminders).toContainText("Email sending isn't set up yet");
});

test("keeps the delivery date on a draft and shows it on the invoice", async ({ page, baseURL }) => {
  const companyId = await signUpWithCompany(page, baseURL);
  await completeProfile(page, baseURL, companyId);
  await addClient(page, baseURL, companyId, "Atelier Martin SARL");
  await page.goto("/invoices");
  await page.getByRole("button", { name: "Create an invoice" }).click();
  await page.getByRole("button", { name: /Atelier Martin SARL/ }).click();
  await page.getByRole("button", { name: "+ Add a line" }).click();
  await page.getByLabel("Line 1 description").fill("Workshop");
  await page.getByLabel("Line 1 unit price").fill("800");
  await page.getByLabel("Delivery or service date").fill("2026-11-30");
  await expect(page.getByLabel("Document preview")).toContainText("Date de la prestation : 30/11/2026");
  await expect(page.getByRole("status").filter({ hasText: /^Saved$/ })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Delivery or service date")).toHaveValue("2026-11-30");
});

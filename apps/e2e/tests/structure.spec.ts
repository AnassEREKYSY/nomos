import { addClient, completeProfile, expect, failOnConsoleErrors, signUpWithCompany, test } from "./support";

const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" }).format(new Date());

test("past the higher VAT threshold, home says so and the structure page switches VAT on", async ({
  page,
  baseURL,
}) => {
  const noErrors = failOnConsoleErrors(page);
  const headers = { origin: new URL(baseURL ?? "http://localhost:3000").origin };
  const companyId = await signUpWithCompany(page, baseURL, { legalFormCode: "micro", activity: null });
  await completeProfile(page, baseURL, companyId);
  const clientId = await addClient(page, baseURL, companyId, "Atelier Martin");

  await page.goto("/home");
  await expect(page.getByRole("heading", { name: "Which ceilings apply to you?" })).toBeVisible();
  await page.getByRole("link", { name: "Set your activity →" }).click();
  await expect(page.getByRole("heading", { name: "Business structure" })).toBeVisible();
  await page.getByLabel(/^Services/).check();
  await page.getByRole("button", { name: "Save activity" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();

  // 42 000 € paid this year, without VAT: past the 41 250 € threshold for services.
  const draft = await page.request.post(`/api/v1/companies/${companyId}/invoices`, {
    headers,
    data: {
      clientId,
      lines: [{ description: "Design", quantity: "42", unitPriceMinor: 100_000, vatRateBp: 0 }],
    },
  });
  const id = ((await draft.json()) as { id: string }).id;
  await page.request.post(`/api/v1/companies/${companyId}/invoices/${id}/issue`, { headers });
  const paid = await page.request.post(`/api/v1/companies/${companyId}/invoices/${id}/payments`, {
    headers,
    data: { amountMinor: 4_200_000, paidOn: today(), method: "bank_transfer" },
  });
  expect(paid.status(), await paid.text()).toBe(201);

  await page.goto("/home");
  await expect(page.getByRole("heading", { name: "VAT is due now" })).toBeVisible();
  await page.getByRole("link", { name: "Charge VAT from today →" }).click();
  await expect(page.getByLabel("From").first()).toHaveValue(today());
  await page.getByRole("button", { name: "Charge VAT from this date" }).click();
  await expect(page.getByText("Charged", { exact: true })).toBeVisible();
  await expect(page.getByText(/^VAT from /)).toBeVisible();

  await page.goto("/home");
  await expect(page.getByRole("heading", { name: "VAT is due now" })).toHaveCount(0);
  noErrors();
});

test("schedules the move from micro to EI for 1 January, then cancels it", async ({ page, baseURL }) => {
  await signUpWithCompany(page, baseURL, { legalFormCode: "micro" });
  await page.goto("/settings/structure");
  const january = `${Number(today().slice(0, 4)) + 1}-01-01`;
  await expect(page.getByLabel("New type")).toHaveValue("ei");
  await expect(page.getByLabel("From").last()).toHaveValue(january);
  await page.getByRole("button", { name: "Schedule the change" }).click();
  const scheduled = page.getByRole("listitem").filter({ hasText: /^EI from 1 Jan/ });
  await expect(scheduled).toBeVisible();
  await expect(page.getByText("Micro-entrepreneur", { exact: true })).toBeVisible();
  await scheduled.getByRole("button", { name: "Cancel" }).click();
  await expect(scheduled).toHaveCount(0);
  await expect(page.getByText(/^Cancelled: EI from/)).toBeVisible();
});

test("a company already charging VAT sees no VAT switch, and a société only société types", async ({
  page,
  baseURL,
}) => {
  await signUpWithCompany(page, baseURL, { legalFormCode: "sasu" });
  await page.goto("/settings/structure");
  await expect(page.getByText("Charged", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Charge VAT from this date" })).toHaveCount(0);
  const options = await page.getByLabel("New type").locator("option").allTextContents();
  expect(options.map((o) => o.split(" · ")[0])).toEqual(["EURL", "SARL", "SAS", "SA"]);
});

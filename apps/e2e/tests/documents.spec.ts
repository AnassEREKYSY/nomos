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

test("a slow save never leaves older lines on the server, and issuing waits for the last one", async ({
  page,
  baseURL,
}) => {
  const companyId = await signUpWithCompany(page, baseURL);
  await completeProfile(page, baseURL, companyId);
  await addClient(page, baseURL, companyId, "Atelier Martin SARL");
  await page.goto("/invoices");
  await page.getByRole("button", { name: "Create an invoice" }).click();
  await page.getByRole("button", { name: /Atelier Martin SARL/ }).click();
  await expect(page.getByRole("heading", { name: "Draft invoice" })).toBeVisible();

  // The second save is held for 3 seconds on the way to the server, as on a bad connection.
  let puts = 0;
  await page.route(/\/api\/v1\/companies\/[^/]+\/invoices\/[^/]+$/, async (route) => {
    if (route.request().method() !== "PUT") return route.continue();
    puts += 1;
    if (puts === 2) await new Promise((resolve) => setTimeout(resolve, 3_000));
    return route.continue();
  });

  await page.getByRole("button", { name: "+ Add a line" }).click();
  await page.getByLabel("Line 1 unit price").fill("100");
  const description = page.getByLabel("Line 1 description");
  for (const text of ["A", "B-old", "C-latest"]) {
    await description.fill(text);
    await page.waitForTimeout(1_200);
  }
  // Wait until the screen says Saved and the held save has landed: the server must hold the last version.
  await expect(page.getByRole("status").filter({ hasText: /^Saved$/ })).toBeVisible({ timeout: 10_000 });
  await page.waitForTimeout(3_500);
  await expect(page.getByRole("status").filter({ hasText: /^Saved$/ })).toBeVisible();
  const onServer = await page.request.get(
    `/api/v1${new URL(page.url()).pathname.replace("/invoices/", `/companies/${companyId}/invoices/`)}`,
  );
  expect(
    ((await onServer.json()) as { lines: { description: string }[] }).lines.map((l) => l.description),
  ).toEqual(["C-latest"]);

  await page.getByRole("button", { name: "Issue invoice" }).click();
  await expect(page.getByRole("heading", { name: /Facture F-/ })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByLabel("Document", { exact: true })).toContainText("C-latest");
  await expect(page.getByLabel("Document", { exact: true })).not.toContainText("B-old");
  // The slow path really ran: the held save, then one more with what was typed meanwhile.
  expect(puts).toBeGreaterThanOrEqual(3);
});

test("says which line is wrong, next to it, and tells screen readers", async ({ page, baseURL }) => {
  const companyId = await signUpWithCompany(page, baseURL);
  await addClient(page, baseURL, companyId, "Atelier Martin SARL");
  await page.goto("/invoices");
  await page.getByRole("button", { name: "Create an invoice" }).click();
  await page.getByRole("button", { name: /Atelier Martin SARL/ }).click();

  await page.getByRole("button", { name: "+ Add a line" }).click();
  await page.getByLabel("Line 1 unit price").fill("100");
  await page.getByRole("button", { name: "Issue invoice" }).click();

  const summary = page.getByRole("alert").filter({ hasText: "Some lines are incomplete" });
  await expect(summary).toBeFocused();
  const descriptionInput = page.getByLabel("Line 1 description");
  await expect(descriptionInput).toHaveAttribute("aria-invalid", "true");
  await expect(descriptionInput).toHaveAccessibleDescription("Describe the line");

  // An amount the API refuses comes back on the line it belongs to.
  await descriptionInput.fill("Huge");
  await page.getByLabel("Line 1 quantity").fill("200000");
  await page.getByLabel("Line 1 unit price").fill("9 999 999");
  await expect(page.getByLabel("Line 1 unit price")).toHaveAccessibleDescription(/too high/, {
    timeout: 5_000,
  });
});

test("an invoice says what it bills and where goods go; a quote carries the 'Bon pour accord' box", async ({
  page,
  baseURL,
}) => {
  const companyId = await signUpWithCompany(page, baseURL, { activity: "sales" });
  await completeProfile(page, baseURL, companyId);
  await addClient(page, baseURL, companyId, "Atelier Martin");
  const headers = { origin: new URL(baseURL ?? "http://localhost:3000").origin };
  const clientId = (
    (await (await page.request.get(`/api/v1/companies/${companyId}/clients`)).json()) as {
      items: { id: string }[];
    }
  ).items[0]?.id;

  const draft = await page.request.post(`/api/v1/companies/${companyId}/invoices`, {
    headers,
    data: {
      clientId,
      lines: [{ description: "Chairs", quantity: "4", unitPriceMinor: 12_000, vatRateBp: 2000 }],
    },
  });
  const id = ((await draft.json()) as { id: string }).id;
  await page.goto(`/invoices/${id}`);
  // From the company's activity: goods.
  await expect(page.getByLabel("What this invoice bills")).toHaveValue("goods");
  const preview = page.getByLabel("Document preview");
  await expect(preview).toContainText("Catégorie de l'opération : livraison de biens");
  await page.getByLabel("What this invoice bills").selectOption("mixed");
  await expect(preview).toContainText("livraison de biens et prestation de services");
  await page.getByLabel("Goods delivered to another address than the client’s").check();
  await page.getByLabel("Street").fill("Entrepôt 7");
  await page.getByLabel("Postal code").fill("13002");
  await page.getByLabel("City").fill("Marseille");
  await expect(preview).toContainText("Adresse de livraison");
  await expect(preview).toContainText("13002 Marseille");

  const quote = await page.request.post(`/api/v1/companies/${companyId}/quotes`, {
    headers,
    data: {
      clientId,
      lines: [{ description: "Table", quantity: "1", unitPriceMinor: 50_000, vatRateBp: 2000 }],
    },
  });
  await page.goto(`/quotes/${((await quote.json()) as { id: string }).id}`);
  await expect(page.getByLabel("Document preview")).toContainText("Bon pour accord");
});

test("asks a 30 % deposit on a quote, then the final invoice deducts it", async ({ page, baseURL }) => {
  const companyId = await signUpWithCompany(page, baseURL);
  await completeProfile(page, baseURL, companyId);
  await addClient(page, baseURL, companyId, "Atelier Martin");
  const headers = { origin: new URL(baseURL ?? "http://localhost:3000").origin };
  const clientId = (
    (await (await page.request.get(`/api/v1/companies/${companyId}/clients`)).json()) as {
      items: { id: string }[];
    }
  ).items[0]?.id;
  const quote = (await (
    await page.request.post(`/api/v1/companies/${companyId}/quotes`, {
      headers,
      data: {
        clientId,
        lines: [{ description: "Website", quantity: "1", unitPriceMinor: 100_000, vatRateBp: 2000 }],
      },
    })
  ).json()) as { id: string };
  await page.request.post(`/api/v1/companies/${companyId}/quotes/${quote.id}/send`, { headers });

  await page.goto(`/quotes/${quote.id}`);
  await page.getByRole("button", { name: "Ask for a deposit" }).click();
  await expect(page.getByLabel("Deposit, % of the quote")).toHaveValue("30");
  await page.getByRole("button", { name: "Create the deposit invoice" }).click();
  await expect(page).toHaveURL(/\/invoices\/[0-9a-f-]+$/);
  const preview = page.getByLabel("Document preview");
  await expect(preview).toContainText("Facture d'acompte");
  await expect(preview).toContainText("Acompte de 30 %");
  const depositId = page.url().split("/").pop() as string;
  const issued = await page.request.post(`/api/v1/companies/${companyId}/invoices/${depositId}/issue`, {
    headers,
  });
  const depositNumber = ((await issued.json()) as { number: string }).number;

  await page.goto(`/quotes/${quote.id}`);
  await page.getByRole("button", { name: "Turn into an invoice" }).click();
  await expect(page).toHaveURL(/\/invoices\/[0-9a-f-]+$/);
  await expect(page.getByLabel("Document preview")).toContainText(`Acompte ${depositNumber}`);
  await expect(page.getByLabel("Document preview")).toContainText("Reste à facturer HT");
});

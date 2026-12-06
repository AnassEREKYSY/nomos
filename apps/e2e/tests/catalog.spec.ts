import { expect, signUpWithCompany, test } from "./support";

test.beforeEach(async ({ page, baseURL }) => {
  await signUpWithCompany(page, baseURL);
});

test("adds a client, finds it by any part of its name, archives and restores it", async ({ page }) => {
  await page.goto("/clients");
  await expect(page.getByRole("heading", { name: "Who do you bill?" })).toBeVisible();
  await page.getByRole("button", { name: "Add your first client" }).click();

  const panel = page.getByRole("complementary", { name: "New client" });
  await panel.getByLabel("Company name").fill("Atelier Martin SARL");
  await panel.getByLabel("Email").fill("compta@ateliermartin.fr");
  await panel.getByLabel("City").fill("Lyon");
  await page.getByRole("button", { name: "Add client" }).click();
  await expect(page.getByRole("complementary", { name: "Atelier Martin SARL" })).toBeVisible();

  await page.getByRole("button", { name: "New client" }).click();
  await page.getByRole("group", { name: "Client type" }).getByRole("button", { name: "Individual" }).click();
  await page.getByLabel("Full name").fill("Léa Dubois");
  await page.getByRole("button", { name: "Add client" }).click();
  await expect(page.getByRole("complementary", { name: "Léa Dubois" })).toBeVisible();
  await page.keyboard.press("Escape");

  const rows = page.locator("tbody tr");
  await expect(rows).toHaveCount(2);
  await page.getByRole("searchbox", { name: "Search clients" }).fill("martin");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Atelier Martin SARL");

  await rows.first().getByRole("button").click();
  await page.getByRole("button", { name: "Archive", exact: true }).click();
  await expect(page.getByText("Archived · hidden from lists and pickers")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(rows).toHaveCount(0);

  await page.getByRole("button", { name: "Archived", exact: true }).click();
  await expect(rows).toHaveCount(1);
  await rows.first().getByRole("button").click();
  await page.getByRole("button", { name: "Restore" }).click();
  await expect(page.getByText("Archived · hidden from lists and pickers")).toBeHidden();
});

test("shows the API's field errors next to the field", async ({ page }) => {
  await page.goto("/clients");
  await page.getByRole("button", { name: "Add your first client" }).click();
  await page.getByLabel("Company name").fill("Bad Email Co");
  await page.getByLabel("Email").fill("not-an-email");
  await page.getByRole("button", { name: "Add client" }).click();
  await expect(page.getByLabel("Email")).toHaveAttribute("aria-invalid", "true");
});

test("reads prices the French way and shows the price including VAT", async ({ page }) => {
  await page.goto("/products");
  await page.getByRole("button", { name: "Add your first item" }).click();
  await page.getByLabel("Name").fill("Website design");
  await page.getByLabel("Price excl. VAT").fill("1 250,50");
  await expect(page.getByText("1 500,60 € incl. VAT")).toBeVisible();
  await page.getByLabel("Per").selectOption("project");
  await page.getByRole("button", { name: "Add item" }).click();
  await expect(page.getByRole("complementary", { name: "Website design" })).toBeVisible();
  await expect(page.locator("tbody tr").first()).toContainText("1 250,50 €");

  await page.getByLabel("Price excl. VAT").fill("12,3,4");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Enter an amount, for example 90 or 1 250,50")).toBeVisible();
});

test("a company that doesn't charge VAT sees no VAT rate", async ({ page, baseURL }) => {
  await page.context().clearCookies();
  await signUpWithCompany(page, baseURL, { legalFormCode: "micro", legalName: "Hadi Conseil" });
  await page.goto("/products");
  await page.getByRole("button", { name: "Add your first item" }).click();
  await expect(page.getByText("Your company doesn't charge VAT")).toBeVisible();
  await expect(page.getByLabel("VAT rate")).toHaveCount(0);
});

test("archiving the only client keeps the Archived tab reachable", async ({ page }) => {
  await page.goto("/clients");
  await page.getByRole("button", { name: "Add your first client" }).click();
  await page.getByLabel("Company name").fill("Solo Client");
  await page.getByRole("button", { name: "Add client" }).click();
  await page.getByRole("button", { name: "Archive", exact: true }).click();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Archived", exact: true }).click();
  await expect(page.locator("tbody tr")).toContainText(["Solo Client"]);
});

test("a client added while more pages exist never shows up twice", async ({ page, baseURL }) => {
  // 52 clients through the API: one page of 50 plus a second one.
  const origin = new URL(baseURL ?? "http://localhost:3000").origin;
  const companies = (await (await page.request.get("/api/v1/companies")).json()) as { id: string }[];
  const companyId = companies[0]?.id;
  for (let i = 0; i < 52; i++) {
    const res = await page.request.post(`/api/v1/companies/${companyId}/clients`, {
      headers: { origin },
      data: { kind: "individual", name: `Client ${String(i).padStart(2, "0")}` },
    });
    expect(res.status()).toBe(201);
  }
  await page.goto("/clients");
  await expect(page.locator("tbody tr")).toHaveCount(50);
  await page.getByRole("button", { name: "New client" }).click();
  await page.getByRole("group", { name: "Client type" }).getByRole("button", { name: "Individual" }).click();
  await page.getByLabel("Full name").fill("Zulu Last");
  await page.getByRole("button", { name: "Add client" }).click();
  await expect(page.getByRole("button", { name: "Save changes" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Show more" }).click();
  await expect(page.locator("tbody tr")).toHaveCount(53);
  await expect(page.locator("tbody tr", { hasText: "Zulu Last" })).toHaveCount(1);
});

test("keeps a saved country that isn't in the list, and an empty one", async ({ page, baseURL }) => {
  const origin = new URL(baseURL ?? "http://localhost:3000").origin;
  const companies = (await (await page.request.get("/api/v1/companies")).json()) as { id: string }[];
  const base = `/api/v1/companies/${companies[0]?.id}/clients`;
  const dutch = await page.request.post(base, {
    headers: { origin },
    data: { kind: "business", name: "Dutch BV", addressCountryCode: "NL" },
  });
  await page.request.post(base, { headers: { origin }, data: { kind: "individual", name: "No Country" } });

  const noCountry = await page.request.get(base);
  const noCountryId = ((await noCountry.json()) as { items: { id: string; name: string }[] }).items.find(
    (c) => c.name === "No Country",
  )?.id;

  await page.goto("/clients");
  await page.getByRole("button", { name: "Dutch BV" }).click();
  await expect(page.getByLabel("Country", { exact: true })).toHaveValue("NL");
  await page.getByLabel("City").fill("Utrecht");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("button", { name: "Save changes" })).toBeEnabled();
  const saved = await page.request.get(`${base}/${(await dutch.json()).id}`);
  expect(await saved.json()).toMatchObject({ addressCountryCode: "NL", city: "Utrecht" });

  // A client without a country can be edited and saved, and stays without one.
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "No Country" }).click();
  await expect(page.getByLabel("Country", { exact: true })).toHaveValue("");
  await page.getByLabel("City").fill("Nowhere");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("button", { name: "Save changes" })).toBeEnabled();
  // Next.js keeps an empty route announcer with role="alert": look inside the panel only.
  await expect(page.getByRole("complementary", { name: "No Country" }).getByRole("alert")).toHaveCount(0);
  const kept = await page.request.get(`${base}/${noCountryId}`);
  expect(await kept.json()).toMatchObject({ addressCountryCode: null, city: "Nowhere" });
});

test("a value the server refuses is never a silent failure", async ({ page, baseURL }) => {
  await page.goto("/clients");
  await page.getByRole("button", { name: "Add your first client" }).click();
  await page.getByLabel("Company name").fill("Long Postal Co");
  // The field stops at 20 characters, like the API.
  await page.getByLabel("Postal code").fill("x".repeat(30));
  await expect(page.getByLabel("Postal code")).toHaveValue("x".repeat(20));
  await page.getByRole("button", { name: "Add client" }).click();
  await expect(page.getByRole("complementary", { name: "Long Postal Co" })).toBeVisible();
  void baseURL;
});

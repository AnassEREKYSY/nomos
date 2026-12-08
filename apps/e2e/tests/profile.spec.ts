import { expect, failOnConsoleErrors, PASSWORD, signUpWithCompany, test } from "./support";

const NEW_PASSWORD = "a brand new long password";

test("changes the name and the password, and signs out the other browsers", async ({
  page,
  browser,
  baseURL,
}) => {
  const noErrors = failOnConsoleErrors(page);
  await signUpWithCompany(page, baseURL);
  const email = ((await (await page.request.get("/api/v1/auth/me")).json()) as { user: { email: string } })
    .user.email;

  // A second browser, signed in to the same account.
  const other = await browser.newContext();
  const otherPage = await other.newPage();
  const signIn = await otherPage.request.post("/api/v1/auth/sign-in", {
    headers: { origin: new URL(baseURL ?? "http://localhost:3000").origin },
    data: { email, password: PASSWORD },
  });
  expect(signIn.status()).toBe(200);

  await page.goto("/settings/profile");
  await expect(page.getByRole("heading", { name: "Your profile" })).toBeVisible();
  await expect(page.getByText("This browser")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Sign out .*last used/ })).toHaveCount(1);

  await page.getByLabel("Name").fill("Anass Demo");
  await page.getByRole("button", { name: "Save name" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Name")).toHaveValue("Anass Demo");

  await page.getByLabel("Current password").fill(PASSWORD);
  await page.getByLabel("New password", { exact: true }).fill(NEW_PASSWORD);
  await page.getByLabel("New password again").fill("something else entirely");
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(page.getByText("The two passwords are different")).toBeVisible();
  await page.getByLabel("New password again").fill(NEW_PASSWORD);
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Password changed" })).toBeVisible();

  expect((await otherPage.request.get("/api/v1/auth/me")).status()).toBe(401);
  await page.reload();
  await expect(page.getByText("You're signed in only here.")).toBeVisible();
  await other.close();
  noErrors();
});

test("signs out one other browser from the list", async ({ page, browser, baseURL }) => {
  await signUpWithCompany(page, baseURL);
  const email = ((await (await page.request.get("/api/v1/auth/me")).json()) as { user: { email: string } })
    .user.email;
  const other = await browser.newContext();
  const otherPage = await other.newPage();
  await otherPage.request.post("/api/v1/auth/sign-in", {
    headers: { origin: new URL(baseURL ?? "http://localhost:3000").origin },
    data: { email, password: PASSWORD },
  });

  await page.goto("/settings/profile");
  await page.getByRole("button", { name: /^Sign out .*last used/ }).click();
  await expect(page.getByRole("button", { name: /^Sign out .*last used/ })).toHaveCount(0);
  expect((await otherPage.request.get("/api/v1/auth/me")).status()).toBe(401);
  expect((await page.request.get("/api/v1/auth/me")).status()).toBe(200);
  await other.close();
});

test("offers Forgot password? on the sign-in page, and says when email isn't set up", async ({ page }) => {
  await page.goto("/sign-in");
  await page.getByRole("link", { name: "Forgot password?" }).click();
  await expect(page).toHaveURL(/\/forgot-password$/);
  await page.getByLabel("Email").fill("someone@example.com");
  await page.getByRole("button", { name: "Send the link" }).click();
  // CI has no email provider, on purpose.
  await expect(page.getByRole("alert").filter({ hasText: "can't send email yet" })).toBeVisible();
});

test('the "This wasn\'t me" page needs the link, and says so when the link is spent', async ({ page }) => {
  const noErrors = failOnConsoleErrors(page);
  await page.goto("/secure-account");
  await expect(page.getByRole("heading", { name: "Secure your account" })).toBeVisible();
  await expect(page.getByRole("alert").filter({ hasText: "needs the link from the email" })).toBeVisible();

  await page.goto(`/secure-account#token=${"A".repeat(43)}`);
  await page.getByLabel("New password", { exact: true }).fill(NEW_PASSWORD);
  await page.getByLabel("New password again").fill(NEW_PASSWORD);
  await page.getByRole("button", { name: "Secure my account" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Ask for a new link" })).toBeVisible();
  noErrors();
});

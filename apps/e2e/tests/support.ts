import { type Page, test as base, expect } from "@playwright/test";
import { createHash, randomBytes } from "node:crypto";

/** Differs between runs, so two runs a minute apart are not the same visitors either. */
const RUN = randomBytes(8).toString("hex");

/**
 * Every test gets its own client address, so the API's per-address sign-up limit (5 a minute) stays as strict as in
 * production while tests run in parallel. CI has no Nginx: the browser talks to the web server, which forwards /api
 * to the API and passes X-Forwarded-For through untouched. The API is started with TRUST_PROXY=127.0.0.1, so it
 * believes that header, and the address each test sets stands in for the one Nginx sets in production.
 * 198.18.0.0/15 is reserved for benchmarking.
 */
export const test = base.extend({
  extraHTTPHeaders: async ({ extraHTTPHeaders }, use, testInfo) => {
    const hash = createHash("sha256")
      .update(
        `${RUN}:${testInfo.testId}:${testInfo.retry}:${testInfo.repeatEachIndex}:${testInfo.project.name}`,
      )
      .digest();
    const ip = `198.${18 + ((hash[0] ?? 0) % 2)}.${hash[1] ?? 0}.${hash[2] ?? 1}`;
    await use({ ...extraHTTPHeaders, "x-forwarded-for": ip });
  },
});
export { expect };

export const PASSWORD = "correct horse battery staple";

let counter = 0;
/** An address no other test, run or retry will use. */
export function uniqueEmail(prefix: string): string {
  counter += 1;
  return `${prefix}-${Date.now()}-${process.pid}-${counter}@e2e.nomos.test`;
}

/**
 * Signs up and creates a company through the API, so tests that are not about onboarding start in the app.
 * page.request shares the browser context's cookies: the session lands where the page will use it.
 * State-changing calls carry the Origin header, like the browser sends, or the API refuses them.
 */
export async function signUpWithCompany(
  page: Page,
  baseURL: string | undefined,
  company: { legalFormCode?: string; legalName?: string; activity?: "services" | "sales" | null } = {},
): Promise<string> {
  const headers = { origin: new URL(baseURL ?? "http://localhost:3000").origin };
  const signUp = await page.request.post("/api/v1/auth/sign-up", {
    headers,
    data: { fullName: "E2E Tester", email: uniqueEmail("e2e"), password: PASSWORD },
  });
  expect(signUp.status(), await signUp.text()).toBe(201);
  const created = await page.request.post("/api/v1/companies", {
    headers,
    data: {
      countryCode: "FR",
      legalFormCode: company.legalFormCode ?? "sasu",
      legalName: company.legalName ?? "Studio E2E",
    },
  });
  expect(created.status(), await created.text()).toBe(201);
  const id = ((await created.json()) as { id: string }).id;
  // What the company does decides what its invoices bill ("Catégorie de l'opération"). null: not said yet.
  const activity = company.activity === undefined ? "services" : company.activity;
  if (activity) {
    const res = await page.request.put(`/api/v1/companies/${id}/structure/activity`, {
      headers,
      data: { activity },
    });
    expect(res.status(), await res.text()).toBe(204);
  }
  return id;
}

/** A valid French SIREN (Luhn), different on each call, for business clients. */
export function randomSiren(): string {
  const body = String(10_000_000 + Math.floor(Math.random() * 89_999_999));
  for (let check = 0; check <= 9; check++) {
    const digits = body + check;
    let sum = 0;
    for (let i = 0; i < 9; i++) {
      let d = Number(digits[8 - i]);
      if (i % 2 === 1) {
        d *= 2;
        if (d > 9) d -= 9;
      }
      sum += d;
    }
    if (sum % 10 === 0) return digits;
  }
  throw new Error("unreachable");
}

/** Fills the company's legal details through the API, so a test can issue documents straight away. */
export async function completeProfile(page: Page, baseURL: string | undefined, companyId: string) {
  const headers = { origin: new URL(baseURL ?? "http://localhost:3000").origin };
  const res = await page.request.put(`/api/v1/companies/${companyId}/profile`, {
    headers,
    data: {
      legalName: "Studio E2E",
      identifiers: { siren: "100000009", rcsCity: "Paris" },
      vatNumber: "FR12100000009",
      shareCapitalMinor: 100_000,
      addressLine1: "12 rue des Arts",
      postalCode: "75011",
      city: "Paris",
    },
  });
  expect(res.status(), await res.text()).toBe(200);
}

/** A business client with a complete address, through the API. */
export async function addClient(
  page: Page,
  baseURL: string | undefined,
  companyId: string,
  name: string,
): Promise<string> {
  const headers = { origin: new URL(baseURL ?? "http://localhost:3000").origin };
  const res = await page.request.post(`/api/v1/companies/${companyId}/clients`, {
    headers,
    data: {
      kind: "business",
      name,
      siren: randomSiren(),
      addressLine1: "4 quai Saint-Antoine",
      postalCode: "69002",
      city: "Lyon",
    },
  });
  expect(res.status(), await res.text()).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

/**
 * Fails the test on a console error from the page, such as a style or script the CSP blocked. The browser's own
 * "Failed to load resource" lines are left out: an expected refusal (a 422 the test provokes) logs one too.
 */
export function failOnConsoleErrors(page: Page): () => void {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error" && !message.text().startsWith("Failed to load resource")) {
      errors.push(message.text());
    }
  });
  return () => expect(errors).toEqual([]);
}

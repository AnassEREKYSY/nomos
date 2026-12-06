import { type Page, test as base, expect } from "@playwright/test";
import { createHash, randomBytes } from "node:crypto";

/** Differs between runs, so two runs a minute apart are not the same visitors either. */
const RUN = randomBytes(8).toString("hex");

/**
 * Every test gets its own client address. The API limits sign-ups and sign-ins per address, as it should; in CI the
 * API trusts the web server on 127.0.0.1 as a proxy (TRUST_PROXY), exactly like Nginx in production, so each test
 * is one visitor instead of all of them sharing localhost. 198.18.0.0/15 is reserved for benchmarking.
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
  company: { legalFormCode?: string; legalName?: string } = {},
): Promise<void> {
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
}

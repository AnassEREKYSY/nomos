import type { CompanySummary } from "@nomos/shared";
import { api } from "./api";

/** After signing in: straight to the app if the user has a company, otherwise to onboarding. */
export async function pathAfterSignIn(): Promise<string> {
  const companies = await api<CompanySummary[]>("/companies");
  return companies.length > 0 ? "/invoices" : "/onboarding";
}

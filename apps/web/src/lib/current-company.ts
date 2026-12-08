import "server-only";
import { type CompanySummary, todayIn } from "@nomos/shared";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { serverGet } from "./server-api";

/** The cookie that remembers which company the user is looking at. Only a choice of view: the API checks access. */
export const COMPANY_COOKIE = "nomos_company";

/** Every company of the user, and the one being looked at: the remembered one if still theirs, else the first. */
export async function userCompanies(): Promise<{
  companies: CompanySummary[];
  company: CompanySummary | undefined;
}> {
  const companies = (await serverGet<CompanySummary[]>("/companies")) ?? [];
  const chosen = (await cookies()).get(COMPANY_COOKIE)?.value;
  return { companies, company: companies.find((c) => c.id === chosen) ?? companies[0] };
}

/** The company being looked at, and today's date where its law applies. */
export async function currentCompany(): Promise<{ company: CompanySummary; today: string }> {
  const { company } = await userCompanies();
  if (!company) redirect("/onboarding");
  return { company, today: todayIn(company.timeZone) };
}

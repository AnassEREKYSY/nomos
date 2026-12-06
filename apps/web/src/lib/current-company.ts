import "server-only";
import { type CompanySummary, todayIn } from "@nomos/shared";
import { redirect } from "next/navigation";
import { serverGet } from "./server-api";

/** The signed-in user's company, and today's date where its law applies. */
export async function currentCompany(): Promise<{ company: CompanySummary; today: string }> {
  const company = (await serverGet<CompanySummary[]>("/companies"))?.[0];
  if (!company) redirect("/onboarding");
  return { company, today: todayIn(company.timeZone) };
}

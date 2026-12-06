import type { CompanyProfile } from "@nomos/shared";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { currentCompany } from "@/lib/current-company";
import { serverGet } from "@/lib/server-api";
import { CompanyForm } from "./CompanyForm";

export const metadata: Metadata = { title: "Company details · Nomos" };

export default async function CompanySettingsPage() {
  const { company } = await currentCompany();
  const profile = await serverGet<CompanyProfile>(`/companies/${company.id}/profile`);
  if (!profile) redirect("/sign-in");
  return <CompanyForm companyId={company.id} initial={profile} canEdit={company.role !== "member"} />;
}

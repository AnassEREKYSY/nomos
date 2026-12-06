import type { Client, CompanySummary, Page } from "@nomos/shared";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { serverGet } from "@/lib/server-api";
import { ClientsView } from "./ClientsView";

export const metadata: Metadata = { title: "Clients · Nomos" };

export default async function ClientsPage() {
  const company = (await serverGet<CompanySummary[]>("/companies"))?.[0];
  if (!company) redirect("/onboarding");
  const first = await serverGet<Page<Client>>(`/companies/${company.id}/clients?limit=50`);
  return (
    <ClientsView
      companyId={company.id}
      companyCountry={company.countryCode}
      initial={first ?? { items: [], nextCursor: null }}
    />
  );
}

import type { Client, Page } from "@nomos/shared";
import type { Metadata } from "next";
import { currentCompany } from "@/lib/current-company";
import { serverGet } from "@/lib/server-api";
import { ClientsView } from "./ClientsView";

export const metadata: Metadata = { title: "Clients · Nomos" };

export default async function ClientsPage() {
  const { company } = await currentCompany();
  const first = await serverGet<Page<Client>>(`/companies/${company.id}/clients?limit=50`);
  return (
    <ClientsView
      companyId={company.id}
      companyCountry={company.countryCode}
      initial={first ?? { items: [], nextCursor: null }}
    />
  );
}

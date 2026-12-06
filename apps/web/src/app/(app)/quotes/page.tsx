import type { DocumentSummary, Page } from "@nomos/shared";
import type { Metadata } from "next";
import { currentCompany } from "@/lib/current-company";
import { serverGet } from "@/lib/server-api";
import { DocumentsView } from "../DocumentsView";

export const metadata: Metadata = { title: "Quotes · Nomos" };

export default async function QuotesPage() {
  const { company, today } = await currentCompany();
  const first = await serverGet<Page<DocumentSummary>>(`/companies/${company.id}/quotes?limit=50`);
  return (
    <DocumentsView
      resource="quotes"
      companyId={company.id}
      today={today}
      initial={first ?? { items: [], nextCursor: null }}
    />
  );
}

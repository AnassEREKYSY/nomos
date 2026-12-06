import type { DocumentSummary, Page } from "@nomos/shared";
import type { Metadata } from "next";
import Link from "next/link";
import { currentCompany } from "@/lib/current-company";
import { serverGet } from "@/lib/server-api";
import { DocumentsView } from "../DocumentsView";
import notice from "./Notice.module.css";

export const metadata: Metadata = { title: "Client invoices · Nomos" };

/** Plain names for the legal details the rules may still need. Unknown keys from the URL are ignored. */
const FIELD_NAMES: Record<string, string> = {
  siren: "SIREN",
  rcsCity: "RCS city",
  address: "address",
  shareCapital: "share capital",
  vatNumber: "VAT number",
};

export default async function InvoicesPage({
  searchParams,
}: {
  searchParams: Promise<{ missing?: string }>;
}) {
  const { company, today } = await currentCompany();
  const { missing } = await searchParams;
  const missingNames = (missing ?? "")
    .split(",")
    .map((key) => FIELD_NAMES[key])
    .filter((name): name is string => Boolean(name));
  const first = await serverGet<Page<DocumentSummary>>(`/companies/${company.id}/invoices?limit=50`);
  return (
    <DocumentsView
      resource="invoices"
      companyId={company.id}
      today={today}
      initial={first ?? { items: [], nextCursor: null }}
      notice={
        missingNames.length > 0 ? (
          <div role="status" className={notice.notice}>
            <strong>A few legal details are still missing:</strong> {missingNames.join(", ")}. They are needed
            before your first invoice. <Link href="/settings/company">Add them now</Link>
          </div>
        ) : null
      }
    />
  );
}

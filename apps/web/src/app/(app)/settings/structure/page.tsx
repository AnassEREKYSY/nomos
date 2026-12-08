import type { CompanyStructure } from "@nomos/shared";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { currentCompany } from "@/lib/current-company";
import { serverGet } from "@/lib/server-api";
import { StructureForms } from "./StructureForms";

export const metadata: Metadata = { title: "Business structure · Nomos" };

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Activity, VAT and legal form. Links from the home page prefill a change: ?vat=DATE or ?legalForm=CODE&from=DATE. */
export default async function StructurePage({
  searchParams,
}: {
  searchParams: Promise<{ vat?: string; legalForm?: string; from?: string }>;
}) {
  const { company } = await currentCompany();
  const structure = await serverGet<CompanyStructure>(`/companies/${company.id}/structure`);
  if (!structure) redirect("/sign-in");
  const params = await searchParams;
  const suggested = {
    vatFrom: params.vat && ISO_DAY.test(params.vat) ? params.vat : undefined,
    legalFormCode: structure.legalFormOptions.some((f) => f.code === params.legalForm)
      ? params.legalForm
      : undefined,
    legalFormFrom: params.from && ISO_DAY.test(params.from) ? params.from : undefined,
  };
  return (
    <StructureForms
      companyId={company.id}
      initial={structure}
      canEdit={company.role !== "member"}
      isOwner={company.role === "owner"}
      suggested={suggested}
    />
  );
}

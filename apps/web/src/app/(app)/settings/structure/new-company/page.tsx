import type { Metadata } from "next";
import { currentCompany } from "@/lib/current-company";
import { serverGet } from "@/lib/server-api";
import docs from "../../../Documents.module.css";
import page from "../../../Page.module.css";
import { type LegalFormChoice, NewCompanyForm } from "./NewCompanyForm";

export const metadata: Metadata = { title: "Start a new company · Nomos" };

/** A new legal person continuing the current company: new SIREN, its own numbering; the current one stays. */
export default async function NewCompanyPage({
  searchParams,
}: {
  searchParams: Promise<{ legalForm?: string }>;
}) {
  const { company } = await currentCompany();
  const forms =
    (await serverGet<LegalFormChoice[]>(`/reference/countries/${company.countryCode}/legal-forms`)) ?? [];
  const { legalForm } = await searchParams;
  const preferred =
    forms.find((f) => f.code === legalForm) ?? forms.find((f) => f.category === "company") ?? forms[0];
  return (
    <main className={`${page.page} ${docs.narrow}`}>
      <div className={page.top}>
        <div>
          <h1 className={page.title}>Start a new company</h1>
          <p className={docs.note}>
            For a new legal person with its own SIREN, such as an EI becoming a SASU or a micro-entrepreneur
            founding an EURL. {company.legalName} stays as it is, with its invoices, payments and reminders:
            you can switch between both from the menu. Same SIREN, only a new regime? Use Business structure
            instead.
          </p>
        </div>
      </div>
      {company.role === "owner" ? (
        <NewCompanyForm
          companyId={company.id}
          currentName={company.legalName}
          forms={forms}
          defaultForm={preferred?.code ?? ""}
        />
      ) : (
        <p className={docs.note}>Only the owner of {company.legalName} can start a new company from it.</p>
      )}
    </main>
  );
}

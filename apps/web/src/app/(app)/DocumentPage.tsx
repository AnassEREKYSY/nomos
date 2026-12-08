import type { Invoice, Page, Product, Quote, ResolvedRules } from "@nomos/shared";
import { notFound, redirect } from "next/navigation";
import { currentCompany, userCompanies } from "@/lib/current-company";
import { serverFind, serverGet } from "@/lib/server-api";
import { DocumentEditor } from "./DocumentEditor";
import { DocumentView } from "./DocumentView";
import { OtherCompanyDocument } from "./OtherCompanyDocument";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One invoice or quote: the editor while it is a draft, the frozen document once issued or sent. */
export async function DocumentPage({ resource, id }: { resource: "invoices" | "quotes"; id: string }) {
  if (!UUID.test(id)) notFound();
  const { company, today } = await currentCompany();
  const doc = await serverFind<Invoice | Quote>(`/companies/${company.id}/${resource}/${id}`);
  if (doc === undefined) {
    // Not in the company being viewed: it may be one of the user's other companies (a link from before a switch).
    const { companies } = await userCompanies();
    for (const other of companies.filter((c) => c.id !== company.id)) {
      if (await serverFind(`/companies/${other.id}/${resource}/${id}`)) {
        return (
          <OtherCompanyDocument
            companyId={other.id}
            companyName={other.legalName}
            href={`/${resource}/${id}`}
          />
        );
      }
    }
    notFound();
  }
  if (doc === null) redirect("/sign-in");
  if (doc.status !== "draft") {
    return (
      <DocumentView
        key={`${doc.id}-${doc.status}`}
        resource={resource}
        companyId={company.id}
        timeZone={company.timeZone}
        today={today}
        doc={doc}
      />
    );
  }
  const [rules, products] = await Promise.all([
    serverGet<ResolvedRules>(`/companies/${company.id}/rules`),
    serverGet<Page<Product>>(`/companies/${company.id}/products?limit=100`),
  ]);
  if (!rules) redirect("/sign-in");
  return (
    <DocumentEditor
      key={doc.id}
      resource={resource}
      companyId={company.id}
      rules={rules}
      today={today}
      initial={doc}
      products={products?.items ?? []}
    />
  );
}

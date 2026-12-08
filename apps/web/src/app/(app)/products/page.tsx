import type { Page, Product, ResolvedRules } from "@nomos/shared";
import type { Metadata } from "next";
import { currentCompany } from "@/lib/current-company";
import { serverGet } from "@/lib/server-api";
import { ProductsView } from "./ProductsView";

export const metadata: Metadata = { title: "Products · Nomos" };

export default async function ProductsPage() {
  const { company } = await currentCompany();
  const [first, rules] = await Promise.all([
    serverGet<Page<Product>>(`/companies/${company.id}/products?limit=50`),
    serverGet<ResolvedRules>(`/companies/${company.id}/rules`),
  ]);
  return (
    <ProductsView
      companyId={company.id}
      currency={company.currency}
      vat={rules?.vat ?? { charged: true, rates: [], defaultRateCode: null, exemptionMentionKey: null }}
      initial={first ?? { items: [], nextCursor: null }}
    />
  );
}

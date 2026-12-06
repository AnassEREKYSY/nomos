import type { Metadata } from "next";
import { DocumentPage } from "../../DocumentPage";

export const metadata: Metadata = { title: "Invoice · Nomos" };

export default async function InvoicePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <DocumentPage resource="invoices" id={id} />;
}

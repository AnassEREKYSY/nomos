import type { Metadata } from "next";
import { DocumentPage } from "../../DocumentPage";

export const metadata: Metadata = { title: "Quote · Nomos" };

export default async function QuotePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <DocumentPage resource="quotes" id={id} />;
}

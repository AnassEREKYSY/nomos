import { StreamableFile } from "@nestjs/common";
import { type Invoice, type Quote } from "@nomos/shared";
import { renderDocumentPdf } from "./document-pdf.js";

/** The PDF as a download named after the document's number ("brouillon.pdf" for a draft). */
export async function pdfFile(doc: (Invoice & { type: "invoice" }) | (Quote & { type: "quote" })) {
  const buffer = await renderDocumentPdf(doc);
  const name = (doc.number ?? "brouillon").replace(/[^A-Za-z0-9._-]/g, "_");
  return new StreamableFile(buffer, {
    type: "application/pdf",
    disposition: `attachment; filename="${name}.pdf"`,
    length: buffer.length,
  });
}

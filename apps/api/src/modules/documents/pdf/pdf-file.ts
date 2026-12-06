import { StreamableFile } from "@nestjs/common";
import { type Invoice, type Quote } from "@nomos/shared";
import { type FastifyRequest } from "fastify";
import { hashSessionToken, SESSION_COOKIE } from "../../auth/session-token.js";
import { renderDocumentPdf } from "./document-pdf.js";

/**
 * Rendering a PDF takes CPU on the event loop: 30 a minute per session is plenty for a person, and keeps one
 * script from slowing everyone down. Keyed on the token's hash, never the raw token.
 */
export const PDF_LIMIT = {
  rateLimit: {
    max: 30,
    timeWindow: "1 minute",
    keyGenerator: (request: FastifyRequest) => {
      const token = request.cookies?.[SESSION_COOKIE];
      return token ? `pdf:${hashSessionToken(token)}` : `pdf:${request.ip}`;
    },
  },
};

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

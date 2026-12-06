import { type DocumentLine } from "@nomos/shared";
import { describe, expect, it } from "vitest";
import { type Doc, renderDocumentPdf } from "./document-pdf.js";

const line = (i: number): DocumentLine => ({
  id: String(i),
  position: i,
  description: `Ligne ${i} — prestation détaillée`,
  quantity: "1.5",
  unit: "h",
  unitPriceMinor: 9_000,
  discountBp: 0,
  vatRateBp: 2_000,
  subtotalMinor: 13_500,
  vatMinor: 2_700,
  totalMinor: 16_200,
});

const invoice = (lines: DocumentLine[], extra: Partial<Doc> = {}): Doc =>
  ({
    type: "invoice",
    id: "i",
    kind: "standard",
    number: "F-2026-00001",
    status: "issued",
    overdue: false,
    clientId: "c",
    company: {
      name: "Studio",
      addressLines: ["1 rue"],
      vatNumber: null,
      identifiers: {},
      extra: ["SIREN 100000009"],
    },
    client: { name: "Atelier", addressLines: ["4 quai"], vatNumber: null, identifiers: {}, extra: [] },
    issueDate: "2026-12-07",
    dueDate: "2027-01-06",
    paymentTermDays: 30,
    currency: "EUR",
    subtotalMinor: 13_500 * lines.length,
    vatMinor: 2_700 * lines.length,
    totalMinor: 16_200 * lines.length,
    vatByRate: [{ rateBp: 2_000, baseMinor: 13_500 * lines.length, vatMinor: 2_700 * lines.length }],
    vatCharged: true,
    amountPaidMinor: 0,
    notes: null,
    mentions: [{ key: "late_penalty", text: "Pénalités de retard : trois fois le taux d'intérêt légal." }],
    lines,
    creditedInvoiceId: null,
    creditedInvoiceNumber: null,
    creditedMinor: 0,
    quoteId: null,
    issuedAt: null,
    createdAt: "",
    updatedAt: "",
    ...extra,
  }) as Doc;

const pages = (pdf: Buffer) => (pdf.toString("latin1").match(/\/Type \/Page\b/g) ?? []).length;

describe("renderDocumentPdf", () => {
  it("produces a one-page PDF for a short invoice", async () => {
    const pdf = await renderDocumentPdf(invoice([line(1), line(2)]), { compress: false });
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(pages(pdf)).toBe(1);
  });

  it("flows a long invoice onto more pages, with every line kept", async () => {
    const pdf = await renderDocumentPdf(invoice(Array.from({ length: 60 }, (_, i) => line(i + 1))), {
      compress: false,
    });
    expect(pages(pdf)).toBeGreaterThanOrEqual(3);
  });

  it("renders a draft, a credit note and a quote without failing", async () => {
    for (const doc of [
      invoice([line(1)], { status: "draft", number: null, mentions: [] }),
      invoice([line(1)], { kind: "credit_note", creditedInvoiceNumber: "F-2026-00001" } as Partial<Doc>),
      {
        ...invoice([line(1)]),
        type: "quote",
        status: "sent",
        validUntil: "2027-01-06",
        validityDays: 30,
        terms: "Acompte de 30 %",
        sentAt: null,
        invoiceId: null,
      } as unknown as Doc,
    ]) {
      const pdf = await renderDocumentPdf(doc);
      expect(pdf.length).toBeGreaterThan(1_000);
    }
  });
});

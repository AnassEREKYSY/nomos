import { type DocumentLine } from "@nomos/shared";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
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

/** The text of each page, as a reader would extract it. */
async function pageTexts(pdf: Buffer): Promise<string[]> {
  const document = await getDocument({ data: new Uint8Array(pdf), useSystemFonts: false }).promise;
  const texts: string[] = [];
  for (let i = 1; i <= document.numPages; i++) {
    const content = await (await document.getPage(i)).getTextContent();
    texts.push(content.items.map((item) => ("str" in item ? item.str : "")).join(" "));
  }
  return texts;
}

describe("renderDocumentPdf", () => {
  it("produces a one-page PDF for a short invoice, without page numbers", async () => {
    const pdf = await renderDocumentPdf(invoice([line(1), line(2)]));
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    const pages = await pageTexts(pdf);
    expect(pages).toHaveLength(1);
    expect(pages[0]).not.toContain("Page 1");
  });

  it.each([30, 60, 200])(
    "flows %i lines onto pages that each carry lines and their number, with no blank page",
    async (count) => {
      const pdf = await renderDocumentPdf(invoice(Array.from({ length: count }, (_, i) => line(i + 1))));
      const pages = await pageTexts(pdf);
      expect(pages.length).toBeGreaterThan(1);
      pages.forEach((text, i) => {
        expect(text).toContain(`Page ${i + 1} / ${pages.length}`);
        expect(text).toMatch(/Ligne \d+/);
      });
      // Every line printed once, in order.
      const printed = pages.join(" ").match(/Ligne \d+/g) ?? [];
      expect(printed).toEqual(Array.from({ length: count }, (_, i) => `Ligne ${i + 1}`));
    },
  );

  it("prints names in Polish, Romanian, Turkish and Czech as written", async () => {
    const names = [
      "Łukasz Wiśniewski sp. z o.o.",
      "ul. Żółwia 5",
      "Știință și Artă SRL",
      "Şişli Ğüzel A.Ş.",
      "Dvořák s.r.o.",
    ];
    const pdf = await renderDocumentPdf(
      invoice([line(1)], {
        client: {
          name: names[0] as string,
          addressLines: names.slice(1),
          vatNumber: null,
          identifiers: {},
          extra: [],
        },
      }),
    );
    const text = (await pageTexts(pdf)).join(" ");
    for (const name of names) expect(text).toContain(name);
  });

  it("never drops a character the font lacks: it prints its plain form or a visible ?", async () => {
    const pdf = await renderDocumentPdf(invoice([{ ...line(1), description: "Demi-journée ½ — 漢" }]));
    const text = (await pageTexts(pdf)).join(" ");
    expect(text).toContain("Demi-journée 1/2 — ?");
  });

  it("keeps the longest unit and the largest amounts inside their row", async () => {
    const big = {
      ...line(1),
      unit: "abonnement-mensuel-premium-xx",
      unitPriceMinor: 1_000_000_000,
      subtotalMinor: 1_000_000_000_000,
    };
    const pdf = await renderDocumentPdf(
      invoice([big, line(2)], {
        subtotalMinor: 1_990_000_000_000,
        vatMinor: 10_000_000_000,
        totalMinor: 2_000_000_000_000,
      }),
    );
    const text = (await pageTexts(pdf)).join(" ");
    // Amounts stay whole: never split over two lines.
    const spaced = (amount: string) => new RegExp(amount.replace(/ /g, "\\s+"));
    expect(text).toMatch(spaced("10 000 000 000,00 €"));
    expect(text).toMatch(spaced("Total TTC 20 000 000 000,00 €"));
    // The next line starts below the long unit, not on top of it.
    expect(text.indexOf("abonnement-mensuel")).toBeLessThan(text.indexOf("Ligne 2"));
  });

  it("prints the delivery address, the operation category, and the quote's acceptance box", async () => {
    const delivered = invoice([line(1)], {
      deliveryAddress: {
        addressLine1: "Entrepôt 7",
        postalCode: "13002",
        city: "Marseille",
        countryCode: "FR",
      },
      mentions: [{ key: "operation_category", text: "Catégorie de l'opération : livraison de biens" }],
    } as Partial<Doc>);
    const text = (await pageTexts(await renderDocumentPdf(delivered))).join(" ");
    expect(text).toContain("Adresse de livraison");
    expect(text).toContain("Entrepôt 7");
    expect(text).toContain("13002 Marseille");
    expect(text).toContain("livraison de biens");

    const quote = {
      ...invoice([line(1)]),
      type: "quote",
      status: "sent",
      validUntil: "2027-01-06",
      validityDays: 30,
      terms: null,
      sentAt: null,
      invoiceId: null,
      acceptance: { title: "Bon pour accord", lines: ["Date :", "Signature et cachet"] },
    } as unknown as Doc;
    const quoteText = (await pageTexts(await renderDocumentPdf(quote))).join(" ");
    expect(quoteText).toContain("Bon pour accord");
    expect(quoteText).toContain("Signature et cachet");
  });

  it("prints the deposits deducted on a final invoice", async () => {
    const final = invoice([line(1)], {
      subtotalMinor: 9_450,
      vatMinor: 1_890,
      totalMinor: 11_340,
      vatByRate: [{ rateBp: 2_000, baseMinor: 9_450, vatMinor: 1_890 }],
      depositDeductions: [
        {
          invoiceId: "d",
          number: "F-2026-00007",
          issueDate: "2026-11-03",
          vatByRate: [{ rateBp: 2_000, baseMinor: 4_050, vatMinor: 810 }],
          subtotalMinor: 4_050,
          vatMinor: 810,
          totalMinor: 4_860,
        },
      ],
    } as Partial<Doc>);
    const text = (await pageTexts(await renderDocumentPdf(final))).join(" ");
    expect(text).toContain("Acompte F-2026-00007 du 03/11/2026");
    expect(text).toContain("Reste à facturer HT");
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

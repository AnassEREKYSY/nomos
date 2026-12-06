import { type DocumentParty, type Invoice, type Quote } from "@nomos/shared";
import PDFDocument from "pdfkit";

/**
 * Renders a quote, an invoice or a credit note as an A4 PDF, from the document as the API returns it: for an
 * issued document that is the frozen snapshot, so the PDF of an old invoice never changes. Drafts carry a
 * "BROUILLON" watermark and no number.
 *
 * The document is written in the language of its country's law (French for France). Labels live in one table
 * so another country adds its own.
 */

export type Doc = (Invoice & { type: "invoice" }) | (Quote & { type: "quote" });

const LABELS = {
  fr: {
    invoice: "FACTURE",
    credit_note: "AVOIR",
    deposit: "FACTURE D'ACOMPTE",
    quote: "DEVIS",
    draft: "BROUILLON",
    draftNote: "Brouillon sans valeur légale",
    issued: "Date d'émission",
    due: "Échéance",
    validUntil: "Valable jusqu'au",
    credits: "Avoir sur la facture",
    billTo: "Facturé à",
    quoteTo: "Destinataire",
    description: "Désignation",
    quantity: "Qté",
    unitPrice: "Prix unitaire HT",
    unitPriceNoVat: "Prix unitaire",
    vat: "TVA",
    amount: "Montant HT",
    amountNoVat: "Montant",
    subtotal: "Total HT",
    vatAt: (rate: string) => `TVA ${rate}`,
    total: "Total TTC",
    totalNoVat: "Total",
    discount: (rate: string) => `remise ${rate}`,
    notes: "Notes",
    terms: "Conditions",
    page: (n: number, of: number) => `Page ${n} / ${of}`,
  },
} as const;

const FONT_FILES = {
  regular: "@fontsource/instrument-sans/files/instrument-sans-latin-400-normal.woff",
  medium: "@fontsource/instrument-sans/files/instrument-sans-latin-600-normal.woff",
  bold: "@fontsource/instrument-sans/files/instrument-sans-latin-700-normal.woff",
};

const INK = "#1C1C1E";
const MUTED = "#6E6E73";
const LINE = "#E5E5EA";
const ACCENT = "#5A4FCF";

const A4 = { width: 595.28, height: 841.89 };
const MARGIN = 48;
const CONTENT = A4.width - MARGIN * 2;

/** The narrow no-break space Intl puts in French numbers isn't in every font; a no-break space is. */
const clean = (text: string) => text.replace(/\u202f/g, "\u00a0");

function money(minor: number, currency: string): string {
  return clean(new Intl.NumberFormat("fr-FR", { style: "currency", currency }).format(minor / 100));
}

function rate(bp: number): string {
  return clean(`${new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 }).format(bp / 100)} %`);
}

function quantity(text: string): string {
  return clean(new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 3 }).format(Number(text)));
}

function day(iso: string | null): string {
  if (!iso) return "—";
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}

export function renderDocumentPdf(doc: Doc, options: { compress?: boolean } = {}): Promise<Buffer> {
  const L = LABELS.fr;
  const pdf = new PDFDocument({
    size: "A4",
    compress: options.compress ?? true,
    margin: MARGIN,
    bufferPages: true,
    info: { Title: doc.number ?? L.draft, Producer: "Nomos", Creator: "Nomos" },
  });
  pdf.registerFont("regular", require.resolve(FONT_FILES.regular));
  pdf.registerFont("medium", require.resolve(FONT_FILES.medium));
  pdf.registerFont("bold", require.resolve(FONT_FILES.bold));

  const chunks: Buffer[] = [];
  pdf.on("data", (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve, reject) => {
    pdf.on("end", () => resolve(Buffer.concat(chunks)));
    pdf.on("error", reject);
  });

  const draft = doc.status === "draft";
  const kind = doc.type === "quote" ? "quote" : doc.kind === "standard" ? "invoice" : doc.kind;
  const title = L[kind];
  const company = doc.company;
  const client = doc.client;

  // Header: company on the left, document title and number on the right.
  let y = MARGIN;
  pdf
    .font("bold")
    .fontSize(15)
    .fillColor(INK)
    .text(company?.name ?? "", MARGIN, y, { width: CONTENT * 0.55 });
  y = pdf.y + 4;
  pdf.font("regular").fontSize(9).fillColor(MUTED);
  for (const line of [...(company?.addressLines ?? []), ...(company?.extra ?? [])]) {
    pdf.text(clean(line), MARGIN, y, { width: CONTENT * 0.55 });
    y = pdf.y + 1;
  }
  const headerBottom = y;
  pdf
    .font("bold")
    .fontSize(20)
    .fillColor(INK)
    .text(title, MARGIN, MARGIN, { width: CONTENT, align: "right" });
  pdf
    .font("medium")
    .fontSize(11)
    .fillColor(draft ? MUTED : ACCENT)
    .text(draft ? L.draftNote : (doc.number ?? ""), MARGIN, pdf.y + 2, { width: CONTENT, align: "right" });
  const meta: [string, string][] = [[L.issued, day(doc.issueDate)]];
  if (doc.type === "invoice" && doc.kind !== "credit_note") meta.push([L.due, day(doc.dueDate)]);
  if (doc.type === "invoice" && doc.creditedInvoiceNumber) meta.push([L.credits, doc.creditedInvoiceNumber]);
  if (doc.type === "quote") meta.push([L.validUntil, day(doc.validUntil)]);
  let my = pdf.y + 10;
  pdf.font("regular").fontSize(9);
  for (const [label, value] of meta) {
    pdf.fillColor(MUTED).text(label, MARGIN + CONTENT * 0.55, my, { width: CONTENT * 0.25, align: "right" });
    pdf.fillColor(INK).text(value, MARGIN + CONTENT * 0.8, my, { width: CONTENT * 0.2, align: "right" });
    my = pdf.y + 2;
  }

  // Client block.
  y = Math.max(headerBottom, my) + 24;
  partyBlock(
    pdf,
    doc.type === "quote" ? L.quoteTo : L.billTo,
    client,
    MARGIN + CONTENT * 0.5,
    y,
    CONTENT * 0.5,
  );
  y = pdf.y + 24;

  // Lines table.
  const cols = doc.vatCharged
    ? { desc: 0.46, qty: 0.08, unit: 0.17, vat: 0.1, amount: 0.19 }
    : { desc: 0.56, qty: 0.08, unit: 0.17, vat: 0, amount: 0.19 };
  const x = {
    desc: MARGIN,
    qty: MARGIN + CONTENT * cols.desc,
    unit: MARGIN + CONTENT * (cols.desc + cols.qty),
    vat: MARGIN + CONTENT * (cols.desc + cols.qty + cols.unit),
    amount: MARGIN + CONTENT * (1 - cols.amount),
  };
  const header = () => {
    pdf.font("medium").fontSize(8.5).fillColor(MUTED);
    pdf.text(L.description, x.desc, y, { width: CONTENT * cols.desc - 8 });
    pdf.text(L.quantity, x.qty, y, { width: CONTENT * cols.qty, align: "right" });
    pdf.text(doc.vatCharged ? L.unitPrice : L.unitPriceNoVat, x.unit, y, {
      width: CONTENT * cols.unit,
      align: "right",
    });
    if (doc.vatCharged) pdf.text(L.vat, x.vat, y, { width: CONTENT * cols.vat, align: "right" });
    pdf.text(doc.vatCharged ? L.amount : L.amountNoVat, x.amount, y, {
      width: CONTENT * cols.amount,
      align: "right",
    });
    y += 16;
    pdf
      .moveTo(MARGIN, y)
      .lineTo(MARGIN + CONTENT, y)
      .lineWidth(0.8)
      .strokeColor(INK)
      .stroke();
    y += 8;
  };
  header();
  for (const line of doc.lines) {
    pdf.font("regular").fontSize(9.5);
    const description = line.discountBp
      ? `${line.description} (${L.discount(rate(line.discountBp))})`
      : line.description;
    const height = pdf.heightOfString(clean(description), { width: CONTENT * cols.desc - 8 });
    if (y + height > A4.height - MARGIN - 160) {
      pdf.addPage();
      y = MARGIN;
      header();
    }
    pdf.fillColor(INK).text(clean(description), x.desc, y, { width: CONTENT * cols.desc - 8 });
    const qtyText = line.unit ? `${quantity(line.quantity)} ${line.unit}` : quantity(line.quantity);
    pdf.text(qtyText, x.qty - 30, y, { width: CONTENT * cols.qty + 30, align: "right" });
    pdf.text(money(line.unitPriceMinor, doc.currency), x.unit, y, {
      width: CONTENT * cols.unit,
      align: "right",
    });
    if (doc.vatCharged)
      pdf.text(rate(line.vatRateBp), x.vat, y, { width: CONTENT * cols.vat, align: "right" });
    pdf.text(money(line.subtotalMinor, doc.currency), x.amount, y, {
      width: CONTENT * cols.amount,
      align: "right",
    });
    y += height + 8;
    pdf
      .moveTo(MARGIN, y - 4)
      .lineTo(MARGIN + CONTENT, y - 4)
      .lineWidth(0.5)
      .strokeColor(LINE)
      .stroke();
  }

  // Totals, aligned right: subtotal, VAT per rate, total.
  y += 8;
  const rows: [string, string, boolean][] = [];
  if (doc.vatCharged) {
    rows.push([L.subtotal, money(doc.subtotalMinor, doc.currency), false]);
    for (const r of doc.vatByRate)
      rows.push([L.vatAt(rate(r.rateBp)), money(r.vatMinor, doc.currency), false]);
    rows.push([L.total, money(doc.totalMinor, doc.currency), true]);
  } else {
    rows.push([L.totalNoVat, money(doc.totalMinor, doc.currency), true]);
  }
  for (const [label, value, strong] of rows) {
    pdf
      .font(strong ? "bold" : "regular")
      .fontSize(strong ? 12 : 9.5)
      .fillColor(strong ? INK : MUTED);
    pdf.text(label, MARGIN + CONTENT * 0.5, y, { width: CONTENT * 0.3, align: "right" });
    pdf.fillColor(INK).text(value, MARGIN + CONTENT * 0.8, y, { width: CONTENT * 0.2, align: "right" });
    y = pdf.y + 5;
  }

  // Notes, terms, then the legal mentions at the foot.
  y += 14;
  const blocks: [string, string | null][] = [[L.notes, doc.notes]];
  if (doc.type === "quote") blocks.push([L.terms, doc.terms]);
  for (const [label, text] of blocks) {
    if (!text) continue;
    pdf.font("medium").fontSize(9).fillColor(INK).text(label, MARGIN, y);
    pdf
      .font("regular")
      .fontSize(9)
      .fillColor(MUTED)
      .text(clean(text), MARGIN, pdf.y + 2, { width: CONTENT * 0.7 });
    y = pdf.y + 10;
  }
  if (doc.mentions.length > 0) {
    pdf.font("regular").fontSize(8).fillColor(MUTED);
    const text = doc.mentions.map((m) => clean(m.text)).join("\n");
    const height = pdf.heightOfString(text, { width: CONTENT });
    const top = Math.max(y + 10, A4.height - MARGIN - height - 20);
    if (top + height > A4.height - MARGIN - 14) pdf.addPage();
    pdf.text(text, MARGIN, Math.min(top, A4.height - MARGIN - height - 20), { width: CONTENT });
  }

  // Watermark and page numbers on every page.
  const pages = pdf.bufferedPageRange();
  for (let i = 0; i < pages.count; i++) {
    pdf.switchToPage(pages.start + i);
    if (draft) {
      pdf.save();
      pdf.rotate(-30, { origin: [A4.width / 2, A4.height / 2] });
      pdf.font("bold").fontSize(90).fillColor(ACCENT).fillOpacity(0.07);
      pdf.text(L.draft, 0, A4.height / 2 - 50, { width: A4.width, align: "center", lineBreak: false });
      pdf.restore();
      pdf.fillOpacity(1);
    }
    if (pages.count > 1) {
      pdf.font("regular").fontSize(8).fillColor(MUTED);
      pdf.text(L.page(i + 1, pages.count), MARGIN, A4.height - MARGIN + 16, {
        width: CONTENT,
        align: "right",
        lineBreak: false,
      });
    }
  }
  pdf.end();
  return done;
}

function partyBlock(
  pdf: PDFKit.PDFDocument,
  label: string,
  party: DocumentParty | null,
  x: number,
  y: number,
  width: number,
) {
  pdf
    .font("medium")
    .fontSize(8.5)
    .fillColor(MUTED)
    .text(label.toUpperCase(), x, y, { width, characterSpacing: 0.4 });
  if (!party) return;
  pdf
    .font("bold")
    .fontSize(11)
    .fillColor(INK)
    .text(clean(party.name), x, pdf.y + 4, { width });
  pdf.font("regular").fontSize(9).fillColor(INK);
  for (const line of [...party.addressLines, ...party.extra]) pdf.text(clean(line), x, pdf.y + 1, { width });
}

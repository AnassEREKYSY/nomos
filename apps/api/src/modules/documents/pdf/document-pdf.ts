import { Logger } from "@nestjs/common";
import { type DocumentParty, type Invoice, type Quote } from "@nomos/shared";
import { create as openFont } from "fontkit";
import { readFileSync } from "node:fs";
import { join } from "node:path";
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
    service: "Date de la prestation",
    depositPaid: "Date de versement de l'acompte",
    validUntil: "Valable jusqu'au",
    credits: "Avoir sur la facture",
    billTo: "Facturé à",
    quoteTo: "Destinataire",
    deliverTo: "Adresse de livraison",
    description: "Désignation",
    quantity: "Qté",
    unitPrice: "Prix unitaire HT",
    unitPriceNoVat: "Prix unitaire",
    vat: "TVA",
    amount: "Montant HT",
    amountNoVat: "Montant",
    subtotal: "Total HT",
    linesTotal: "Total des lignes HT",
    subtotalNet: "Reste à facturer HT",
    depositDeducted: (number: string, date: string) => `Acompte ${number} du ${date}`,
    vatAt: (rate: string) => `TVA ${rate}`,
    total: "Total TTC",
    totalNoVat: "Total",
    discount: (rate: string) => `remise ${rate}`,
    notes: "Notes",
    terms: "Conditions",
    page: (n: number, of: number) => `Page ${n} / ${of}`,
  },
} as const;

/**
 * Instrument Sans with latin and latin-ext merged (scripts/build-fonts.py), so names in Polish, Czech, Romanian or
 * Turkish print. Same path from src/ and dist/. Read once, at the first PDF.
 */
const FONT_DIR = join(__dirname, "../../../../assets/fonts");
let fonts: { regular: Buffer; medium: Buffer; bold: Buffer; covers: Set<number> } | null = null;
/** Called at startup: a missing or broken font file stops the boot, not the first customer's invoice. */
export function loadFonts() {
  if (!fonts) {
    const read = (name: string) => readFileSync(join(FONT_DIR, `InstrumentSans-${name}.ttf`));
    const regular = read("Regular");
    const font = openFont(regular);
    if (!("characterSet" in font)) throw new Error("The document font is a collection, expected one font");
    fonts = { regular, medium: read("SemiBold"), bold: read("Bold"), covers: new Set(font.characterSet) };
  }
  return fonts;
}

const logger = new Logger("DocumentPdf");

const INK = "#1C1C1E";
const MUTED = "#6E6E73";
const LINE = "#E5E5EA";
const ACCENT = "#5A4FCF";

const A4 = { width: 595.28, height: 841.89 };
const MARGIN = 48;
const CONTENT = A4.width - MARGIN * 2;

/**
 * Text as the font can print it. pdfkit drops a character the font lacks without a word, which would print a
 * wrong name on a legal document. So a missing character becomes its compatibility form when the font has that
 * ("½" → "1/2"), and otherwise a visible "?", and the PDF logs it.
 */
let unprintable = new Set<string>();
function clean(text: string): string {
  const { covers } = loadFonts();
  let out = "";
  for (const char of text.replace(/\u202f/g, "\u00a0")) {
    if (covers.has(char.codePointAt(0) as number) || char === "\n") {
      out += char;
      continue;
    }
    const compatible = char.normalize("NFKD").replace(/\u2044/g, "/");
    if ([...compatible].every((c) => covers.has(c.codePointAt(0) as number))) {
      out += compatible;
    } else {
      out += "?";
      unprintable.add(char);
    }
  }
  return out;
}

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
  const files = loadFonts();
  pdf.registerFont("regular", files.regular);
  pdf.registerFont("medium", files.medium);
  pdf.registerFont("bold", files.bold);
  unprintable = new Set();

  /** One line of text, never wrapped: the font shrinks until it fits, so an amount is never cut in two. */
  const fit = (text: string, at: number, top: number, columnWidth: number, font: string, size: number) => {
    // A gap on the left, so a shrunk amount never touches the column before it.
    const width = columnWidth - 8;
    at += 8;
    pdf.font(font).fontSize(size);
    let current = size;
    while (current > 6 && pdf.widthOfString(text) > width) {
      current -= 0.5;
      pdf.fontSize(current);
    }
    pdf.text(text, at, top, { width, align: "right", lineBreak: false });
    pdf.fontSize(size);
  };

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
    .text(clean(company?.name ?? ""), MARGIN, y, { width: CONTENT * 0.55 });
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
    .text(draft ? L.draftNote : clean(doc.number ?? ""), MARGIN, pdf.y + 2, {
      width: CONTENT,
      align: "right",
    });
  const meta: [string, string][] = [[L.issued, day(doc.issueDate)]];
  if (doc.type === "invoice" && doc.serviceDate && doc.serviceDate !== doc.issueDate) {
    meta.push([doc.kind === "deposit" ? L.depositPaid : L.service, day(doc.serviceDate)]);
  }
  if (doc.type === "invoice" && doc.kind !== "credit_note") meta.push([L.due, day(doc.dueDate)]);
  if (doc.type === "invoice" && doc.creditedInvoiceNumber)
    meta.push([L.credits, clean(doc.creditedInvoiceNumber)]);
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
  // Goods delivered elsewhere: the address, a mandatory mention since September 2026 in France.
  if (doc.type === "invoice" && doc.deliveryAddress) {
    const d = doc.deliveryAddress;
    const lines = [d.addressLine1, d.addressLine2, `${d.postalCode} ${d.city}`, d.countryCode]
      .filter((line): line is string => Boolean(line))
      .map(clean);
    pdf
      .font("medium")
      .fontSize(8.5)
      .fillColor(MUTED)
      .text(L.deliverTo, MARGIN + CONTENT * 0.5, y - 12);
    pdf
      .font("regular")
      .fontSize(9)
      .fillColor(INK)
      .text(lines.join("\n"), MARGIN + CONTENT * 0.5, pdf.y + 2, {
        width: CONTENT * 0.5,
      });
    y = pdf.y + 20;
  }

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
    const description = clean(
      line.discountBp ? `${line.description} (${L.discount(rate(line.discountBp))})` : line.description,
    );
    const descWidth = CONTENT * cols.desc - 8;
    // The unit goes under the quantity, small, and may wrap: the row is as tall as its tallest cell.
    const qtyWidth = CONTENT * cols.qty + 30;
    const unit = line.unit ? clean(line.unit) : null;
    const unitHeight = unit ? pdf.fontSize(7.5).heightOfString(unit, { width: qtyWidth, align: "right" }) : 0;
    pdf.fontSize(9.5);
    const height = Math.max(pdf.heightOfString(description, { width: descWidth }), 12 + unitHeight);
    if (y + height > A4.height - MARGIN - 160) {
      pdf.addPage();
      y = MARGIN;
      header();
    }
    // The header leaves its own font set: every row starts from the body font.
    pdf.font("regular").fontSize(9.5).fillColor(INK).text(description, x.desc, y, { width: descWidth });
    fit(quantity(line.quantity), x.qty - 30, y, qtyWidth, "regular", 9.5);
    if (unit) {
      pdf
        .font("regular")
        .fontSize(7.5)
        .fillColor(MUTED)
        .text(unit, x.qty - 30, y + 12, { width: qtyWidth, align: "right" });
      pdf.fillColor(INK);
    }
    fit(money(line.unitPriceMinor, doc.currency), x.unit, y, CONTENT * cols.unit, "regular", 9.5);
    if (doc.vatCharged) fit(rate(line.vatRateBp), x.vat, y, CONTENT * cols.vat, "regular", 9.5);
    fit(money(line.subtotalMinor, doc.currency), x.amount, y, CONTENT * cols.amount, "regular", 9.5);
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
  // A final invoice: the lines' total, then each deposit invoice deducted, then the amounts left to pay.
  const deductions = doc.type === "invoice" ? (doc.depositDeductions ?? []) : [];
  if (deductions.length > 0) {
    const deducted = deductions.reduce((s, d) => s + d.subtotalMinor, 0);
    rows.push([L.linesTotal, money(doc.subtotalMinor + deducted, doc.currency), false]);
    for (const d of deductions)
      rows.push([
        L.depositDeducted(clean(d.number), day(d.issueDate)),
        money(-d.subtotalMinor, doc.currency),
        false,
      ]);
  }
  if (doc.vatCharged) {
    rows.push([
      deductions.length > 0 ? L.subtotalNet : L.subtotal,
      money(doc.subtotalMinor, doc.currency),
      false,
    ]);
    for (const r of doc.vatByRate)
      rows.push([L.vatAt(rate(r.rateBp)), money(r.vatMinor, doc.currency), false]);
    rows.push([L.total, money(doc.totalMinor, doc.currency), true]);
  } else {
    rows.push([L.totalNoVat, money(doc.totalMinor, doc.currency), true]);
  }
  for (const [label, value, strong] of rows) {
    const font = strong ? "bold" : "regular";
    const size = strong ? 12 : 9.5;
    pdf.fillColor(strong ? INK : MUTED);
    fit(label, MARGIN + CONTENT * 0.4, y, CONTENT * 0.28, font, size);
    pdf.fillColor(INK);
    fit(value, MARGIN + CONTENT * 0.68, y, CONTENT * 0.32, font, size);
    y += size + 7;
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
  // The box the client signs to accept a quote ("Bon pour accord"), with room to write.
  if (doc.type === "quote" && doc.acceptance) {
    const width = CONTENT * 0.5;
    const left = MARGIN + CONTENT - width;
    const height = 26 + doc.acceptance.lines.length * 22;
    if (y + height > A4.height - MARGIN - 60) {
      pdf.addPage();
      y = MARGIN;
    }
    pdf.roundedRect(left, y, width, height, 4).lineWidth(0.6).strokeColor(MUTED).stroke();
    pdf
      .font("medium")
      .fontSize(9)
      .fillColor(INK)
      .text(clean(doc.acceptance.title), left + 10, y + 10, {
        width: width - 20,
      });
    let line = y + 28;
    pdf.font("regular").fontSize(8).fillColor(MUTED);
    for (const text of doc.acceptance.lines) {
      pdf.text(clean(text), left + 10, line, { width: width - 20 });
      line += 22;
    }
    y += height + 10;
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
      // The footer sits in the bottom margin: with the margin left in place, pdfkit would open a new page for it.
      const bottom = pdf.page.margins.bottom;
      pdf.page.margins.bottom = 0;
      pdf.font("regular").fontSize(8).fillColor(MUTED);
      pdf.text(L.page(i + 1, pages.count), MARGIN, A4.height - MARGIN + 16, {
        width: CONTENT,
        align: "right",
        lineBreak: false,
      });
      pdf.page.margins.bottom = bottom;
    }
  }
  if (unprintable.size > 0) {
    // Never the text itself (it can be personal data): which characters, so the font can be extended.
    logger.warn(
      `Printed ${[...unprintable].map((c) => `U+${(c.codePointAt(0) as number).toString(16).toUpperCase()}`).join(", ")} as "?" in ${doc.type} ${doc.id}`,
    );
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

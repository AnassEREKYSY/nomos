import { z } from "zod";
import { MAX_UNIT_PRICE_MINOR } from "./catalog.js";
import { type Mention } from "./rules.js";

/* ------------------------------------------------------------------------------------------------------------
 * Amounts
 *
 * Everything is integer arithmetic. A quantity is kept in thousandths (1.5 → 1500), prices in minor units, rates in
 * basis points. One line's net amount is price × quantity × (1 − discount), computed with BigInt and rounded once,
 * half away from zero. VAT is computed per rate on the sum of the lines at that rate, the way French invoices show
 * it, so the VAT printed for a rate is exactly rate × base.
 * ---------------------------------------------------------------------------------------------------------- */

/** Divides with rounding half away from zero. Both numbers are non-negative here. */
function divRound(numerator: bigint, denominator: bigint): bigint {
  return (numerator * 2n + denominator) / (denominator * 2n);
}

/** "1,5", "1.5", "2" or 1.5 → 1500 thousandths. Null when not a positive quantity with at most 3 decimals. */
export function quantityToMilli(value: string | number): number | null {
  const text = String(value).trim().replace(",", ".");
  const match = /^(\d{1,7})(?:\.(\d{1,3}))?$/.exec(text);
  if (!match) return null;
  const milli = Number(match[1]) * 1000 + Number((match[2] ?? "").padEnd(3, "0"));
  return milli > 0 ? milli : null;
}

/** 1500 → "1.5", 2000 → "2": the canonical text stored in the database. */
export function milliToQuantity(milli: number): string {
  const whole = Math.trunc(milli / 1000);
  const fraction = String(milli % 1000)
    .padStart(3, "0")
    .replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : String(whole);
}

export interface LineAmounts {
  subtotalMinor: number;
  vatMinor: number;
  totalMinor: number;
}

export function lineNetMinor(unitPriceMinor: number, quantityMilli: number, discountBp: number): number {
  const numerator = BigInt(unitPriceMinor) * BigInt(quantityMilli) * BigInt(10_000 - discountBp);
  return Number(divRound(numerator, 10_000_000n));
}

export function vatOf(baseMinor: number, rateBp: number): number {
  return Number(divRound(BigInt(baseMinor) * BigInt(rateBp), 10_000n));
}

export interface PricedLine {
  quantity: string | number;
  unitPriceMinor: number;
  discountBp: number;
  vatRateBp: number;
}

export interface DocumentTotals {
  lines: LineAmounts[];
  /** One entry per VAT rate used, highest rate first. */
  vatByRate: { rateBp: number; baseMinor: number; vatMinor: number }[];
  subtotalMinor: number;
  vatMinor: number;
  totalMinor: number;
}

/**
 * Totals of a document. A line's own VAT is informative; the document's VAT is the sum of the per-rate amounts,
 * which is what the law asks to print. When VAT isn't charged, every rate counts as 0.
 */
export function computeTotals(lines: PricedLine[], vatCharged: boolean): DocumentTotals {
  const byRate = new Map<number, number>();
  const amounts = lines.map((line) => {
    const milli = quantityToMilli(line.quantity);
    if (milli === null) throw new Error(`Invalid quantity: ${line.quantity}`);
    const rate = vatCharged ? line.vatRateBp : 0;
    const subtotalMinor = lineNetMinor(line.unitPriceMinor, milli, line.discountBp);
    const vatMinor = vatOf(subtotalMinor, rate);
    byRate.set(rate, (byRate.get(rate) ?? 0) + subtotalMinor);
    return { subtotalMinor, vatMinor, totalMinor: subtotalMinor + vatMinor };
  });
  const vatByRate = [...byRate.entries()]
    .sort(([a], [b]) => b - a)
    .map(([rateBp, baseMinor]) => ({ rateBp, baseMinor, vatMinor: vatOf(baseMinor, rateBp) }));
  const subtotalMinor = amounts.reduce((sum, line) => sum + line.subtotalMinor, 0);
  const vatMinor = vatByRate.reduce((sum, rate) => sum + rate.vatMinor, 0);
  return { lines: amounts, vatByRate, subtotalMinor, vatMinor, totalMinor: subtotalMinor + vatMinor };
}

/**
 * The mentions a document must carry: those for its kind, and business-only ones only for a business client.
 * The API freezes this list when issuing; the editor's preview shows the same list before.
 */
export function applicableMentions(
  mentions: Mention[],
  kind: "quote" | "invoice" | "credit_note",
  clientKind: "business" | "individual",
): { key: string; text: string }[] {
  return mentions
    .filter((m) => m.appliesTo.includes(kind) && (!m.b2bOnly || clientKind === "business"))
    .map((m) => ({ key: m.key, text: m.text }));
}

export const operationCategories = ["services", "goods", "mixed"] as const;
export type OperationCategory = (typeof operationCategories)[number];

/** The line an invoice prints about what it bills, when the rules ask for one (France since 1 September 2026). */
export function operationCategoryMention(
  labels: { goods: string; services: string; mixed: string } | null,
  category: OperationCategory | null,
): { key: string; text: string } | null {
  return labels && category ? { key: "operation_category", text: labels[category] } : null;
}

export interface DeliveryAddress {
  addressLine1: string;
  addressLine2?: string | null;
  postalCode: string;
  city: string;
  countryCode: string;
}

/* ------------------------------------------------------------------------------------------------------------
 * Dates
 *
 * An issue date is a legal fact in the company's country: an invoice issued at 00:30 in Paris on 1 January is
 * dated 1 January, even though it is still 31 December in UTC. Dates travel as "YYYY-MM-DD".
 * ---------------------------------------------------------------------------------------------------------- */

const dayFormats = new Map<string, Intl.DateTimeFormat>();

/** Today's date in an IANA time zone, as "YYYY-MM-DD". */
export function todayIn(timeZone: string, now: Date = new Date()): string {
  let format = dayFormats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    dayFormats.set(timeZone, format);
  }
  return format.format(now);
}

/** "2026-12-31" + 1 → "2027-01-01". Pure calendar arithmetic, no time zone involved. */
export function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/* ------------------------------------------------------------------------------------------------------------
 * Requests and responses
 * ---------------------------------------------------------------------------------------------------------- */

export const MAX_LINES = 200;
/** A line can't exceed 10 billion in the main unit: 200 such lines, with VAT, stay far below 2^53 minor units. */
export const MAX_LINE_MINOR = 1_000_000_000_000;

export const lineInputSchema = z
  .object({
    description: z.string().trim().min(1, "Describe the line").max(500),
    quantity: z
      .union([z.string(), z.number()])
      .refine((value) => quantityToMilli(value) !== null, "Enter a quantity above 0, up to 3 decimals")
      .transform((value) => milliToQuantity(quantityToMilli(value) as number)),
    unit: z
      .string()
      .trim()
      .max(30)
      .transform((value) => (value === "" ? null : value))
      .nullable()
      .optional(),
    unitPriceMinor: z.number().int().min(0).max(MAX_UNIT_PRICE_MINOR),
    discountBp: z.number().int().min(0).max(10_000).default(0),
    vatRateBp: z.number().int().min(0).max(10_000).default(0),
  })
  .refine(
    (line) =>
      lineNetMinor(line.unitPriceMinor, quantityToMilli(line.quantity) ?? 0, line.discountBp) <=
      MAX_LINE_MINOR,
    { message: "This line's amount is too high", path: ["unitPriceMinor"] },
  );

export type LineInput = z.infer<typeof lineInputSchema>;

const optionalNotes = z
  .string()
  .trim()
  .max(2000)
  .transform((value) => (value === "" ? null : value))
  .nullable()
  .optional();

/** A draft can be saved half done: lines may be empty until it is issued. */
const isoDay = z.iso.date("Use a date like 2026-12-08");

export const invoiceDraftSchema = z.object({
  clientId: z.uuid("Choose a client"),
  /** Days between the issue date and the due date. Defaults to the rules' payment term. */
  paymentTermDays: z.number().int().min(0).max(365).nullable().optional(),
  /** When the goods were delivered or the service done, if not on the issue date (printed when set). */
  serviceDate: isoDay.nullable().optional(),
  /** What the invoice bills: goods, services or both. Printed where the law asks for it. */
  operationCategory: z.enum(operationCategories).nullable().optional(),
  /** Where goods are delivered, when not the client's address. Printed when set. */
  deliveryAddress: z
    .object({
      addressLine1: z.string().trim().min(1, "Enter the street").max(200),
      addressLine2: z.string().trim().max(200).nullable().optional(),
      postalCode: z.string().trim().min(1, "Enter the postal code").max(20),
      city: z.string().trim().min(1, "Enter the city").max(100),
      countryCode: z.string().regex(/^[A-Z]{2}$/),
    })
    .nullable()
    .optional(),
  notes: optionalNotes,
  lines: z.array(lineInputSchema).max(MAX_LINES, `At most ${MAX_LINES} lines`),
});

export const quoteDraftSchema = z.object({
  clientId: z.uuid("Choose a client"),
  /** Days the quote stays valid after it is sent. */
  validityDays: z.number().int().min(1).max(365).nullable().optional(),
  notes: optionalNotes,
  terms: optionalNotes,
  lines: z.array(lineInputSchema).max(MAX_LINES, `At most ${MAX_LINES} lines`),
});

/** A credit note copies the whole invoice unless lines are given. */
export const creditNoteSchema = z.object({
  lines: z.array(lineInputSchema).min(1).max(MAX_LINES).optional(),
  notes: optionalNotes,
});

export const quoteDecisionSchema = z.object({ decision: z.enum(["accepted", "refused"]) });

export type InvoiceDraftInput = z.infer<typeof invoiceDraftSchema>;
export type QuoteDraftInput = z.infer<typeof quoteDraftSchema>;
export type CreditNoteInput = z.infer<typeof creditNoteSchema>;
export type QuoteDecision = z.infer<typeof quoteDecisionSchema>;

export const invoiceStatuses = ["draft", "issued", "partially_paid", "paid", "cancelled"] as const;
export type InvoiceStatus = (typeof invoiceStatuses)[number];
export const quoteStatuses = ["draft", "sent", "accepted", "refused", "expired"] as const;
export type QuoteStatus = (typeof quoteStatuses)[number];

/** List query: comma-separated statuses, each one checked, so an unknown value is a 400 and never reaches SQL. */
function listQuery<S extends string>(statuses: readonly S[]) {
  return z.object({
    status: z
      .string()
      .max(100)
      .optional()
      .transform((value) => (value ? value.split(",").filter(Boolean) : []))
      .pipe(z.array(z.enum(statuses as unknown as [S, ...S[]]))),
    q: z.string().trim().max(100).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    cursor: z.string().max(400).optional(),
  });
}

export const invoiceListQuerySchema = listQuery(invoiceStatuses);
export const quoteListQuerySchema = listQuery(quoteStatuses);
export type InvoiceListQuery = z.infer<typeof invoiceListQuerySchema>;
export type QuoteListQuery = z.infer<typeof quoteListQuerySchema>;

export interface DocumentLine extends LineAmounts {
  id: string;
  position: number;
  description: string;
  quantity: string;
  unit: string | null;
  unitPriceMinor: number;
  discountBp: number;
  vatRateBp: number;
}

/** A party as printed on a document: frozen at issue, live while it is a draft. */
export interface DocumentParty {
  name: string;
  addressLines: string[];
  vatNumber: string | null;
  identifiers: Record<string, string>;
  extra: string[];
}

interface DocumentBase {
  id: string;
  number: string | null;
  clientId: string;
  client: DocumentParty | null;
  company: DocumentParty | null;
  issueDate: string | null;
  currency: string;
  subtotalMinor: number;
  vatMinor: number;
  totalMinor: number;
  vatByRate: DocumentTotals["vatByRate"];
  vatCharged: boolean;
  notes: string | null;
  mentions: { key: string; text: string }[];
  lines: DocumentLine[];
  createdAt: string;
  updatedAt: string;
}

export const paymentMethods = ["bank_transfer", "card", "cash", "cheque", "other"] as const;
export type PaymentMethod = (typeof paymentMethods)[number];

/** A payment received against an invoice. Amounts in minor units, like every amount. */
export const paymentInputSchema = z.object({
  amountMinor: z
    .number("Enter an amount")
    .int("Use cents, a whole number")
    .positive("Enter an amount above 0")
    .max(MAX_LINE_MINOR, "That amount is too high"),
  paidOn: isoDay,
  method: z.enum(paymentMethods, "Choose how it was paid"),
  reference: z
    .string()
    .trim()
    .max(100)
    .optional()
    .transform((v) => (v ? v : null)),
});
export type PaymentInput = z.input<typeof paymentInputSchema>;
/** A payment as the API has checked it. */
export type PaymentData = z.output<typeof paymentInputSchema>;

/** Cancels a payment recorded by mistake. Payments are never deleted: the reversal stays in the history. */
export const paymentReversalSchema = z.object({
  reason: z.string().trim().min(3, "Say why, in a few words").max(300),
});
export type PaymentReversalInput = z.input<typeof paymentReversalSchema>;

export interface Payment {
  id: string;
  amountMinor: number;
  paidOn: string;
  method: PaymentMethod;
  reference: string | null;
  createdAt: string;
  /** Set when the payment was reversed: it no longer counts. */
  reversal: { reason: string; createdAt: string } | null;
}

export interface Invoice extends DocumentBase {
  kind: "standard" | "deposit" | "credit_note";
  status: InvoiceStatus;
  serviceDate: string | null;
  operationCategory: OperationCategory | null;
  deliveryAddress: DeliveryAddress | null;
  /** On a final invoice made from a quote: the deposit invoices deducted (amounts above are net of them). */
  depositDeductions: DepositDeduction[];
  /** What the client still owes: the total, less issued credit notes and payments. 0 for a credit note. */
  amountDueMinor: number;
  /** Paid more than is owed after credit notes: money to give back to the client. */
  refundDueMinor: number;
  /** Changes on every draft save. Send it back as If-Match so a save never overwrites a newer version. */
  version: number;
  payments: Payment[];
  /** Derived, never stored: issued or partly paid, and past its due date. */
  overdue: boolean;
  dueDate: string | null;
  paymentTermDays: number | null;
  amountPaidMinor: number;
  creditedInvoiceId: string | null;
  creditedInvoiceNumber: string | null;
  /** Total of the issued credit notes against this invoice. */
  creditedMinor: number;
  quoteId: string | null;
  issuedAt: string | null;
}

/**
 * A deposit asked on a quote: a share of it (basis points, 3000 = 30 %) or an amount including VAT. The deposit
 * invoice splits it across the quote's VAT rates in the quote's proportions.
 */
export const depositRequestSchema = z
  .object({
    percentBp: z.number().int().min(1).max(10_000).optional(),
    amountMinor: z.number().int().positive().max(MAX_LINE_MINOR).optional(),
  })
  .refine(
    (v) => (v.percentBp === undefined) !== (v.amountMinor === undefined),
    "Give a percentage or an amount",
  );
export type DepositRequest = z.infer<typeof depositRequestSchema>;

/** A deposit invoice deducted on the final invoice, at what is left of it after its own credit notes. */
export interface DepositDeduction {
  invoiceId: string;
  number: string;
  issueDate: string;
  vatByRate: DocumentTotals["vatByRate"];
  subtotalMinor: number;
  vatMinor: number;
  totalMinor: number;
}

/** What the earlier deposits of a quote already took: their total with VAT, and their base at each rate. */
export interface DepositsTaken {
  totalMinor: number;
  baseByRate: Map<number, number>;
}

/**
 * The lines of a deposit invoice: one per VAT rate of the quote. Rounded cumulatively, like the closing credit note:
 * at each rate the deposit takes round(share so far × base) minus what earlier deposits took, never more than what
 * is left. Deposits adding up to the whole quote therefore take its bases exactly, so the final invoice always
 * closes at zero. The share is of the quote's total with VAT, so an amount and a percentage behave the same.
 */
export function depositLines(
  quote: { number: string; totalMinor: number; vatByRate: DocumentTotals["vatByRate"] },
  request: DepositRequest,
  taken: DepositsTaken = { totalMinor: 0, baseByRate: new Map() },
): LineInput[] {
  const total = Math.max(1, quote.totalMinor);
  const asked = depositAsked(quote.totalMinor, request);
  // A deposit that covers what is left of the quote, give or take the cents earlier roundings moved, closes it:
  // it takes exactly the bases left, so the final invoice ends at zero. Never past the whole quote.
  const left = quote.totalMinor - taken.totalMinor;
  const closes = Math.abs(asked - left) <= depositTolerance(quote.vatByRate.length);
  const share = closes ? 1 : Math.min(1, (taken.totalMinor + asked) / total);
  const label =
    request.percentBp !== undefined
      ? `Acompte de ${formatPercentFr(request.percentBp)} sur le devis ${quote.number}`
      : `Acompte sur le devis ${quote.number}`;
  const many = quote.vatByRate.length > 1;
  return quote.vatByRate
    .map((rate) => {
      const before = taken.baseByRate.get(rate.rateBp) ?? 0;
      const upTo = share >= 1 ? rate.baseMinor : Math.round(rate.baseMinor * share);
      return {
        description: many ? `${label} (TVA ${formatPercentFr(rate.rateBp)})` : label,
        quantity: "1",
        unit: null,
        unitPriceMinor: Math.max(0, Math.min(rate.baseMinor - before, upTo - before)),
        discountBp: 0,
        vatRateBp: rate.rateBp,
      };
    })
    .filter((line) => line.unitPriceMinor > 0);
}

/** The amount with VAT a deposit request asks for. */
export function depositAsked(quoteTotalMinor: number, request: DepositRequest): number {
  return request.percentBp !== undefined
    ? Math.round((quoteTotalMinor * request.percentBp) / 10_000)
    : (request.amountMinor as number);
}

/** The cents per-rate rounding can move between a quote and its deposits: two per VAT rate. */
export function depositTolerance(rates: number): number {
  return 2 * rates;
}

function formatPercentFr(bp: number): string {
  return `${(bp / 100).toLocaleString("fr-FR", { maximumFractionDigits: 2 })} %`;
}

/**
 * The final invoice's amounts once its deposits are deducted, rate by rate: the VAT already invoiced on a deposit
 * isn't charged twice. Returns null when a deposit is more than the invoice at some rate.
 */
export function deductDeposits(
  totals: Pick<DocumentTotals, "vatByRate" | "subtotalMinor" | "vatMinor" | "totalMinor">,
  deductions: Pick<DepositDeduction, "vatByRate">[],
): Pick<DocumentTotals, "vatByRate" | "subtotalMinor" | "vatMinor" | "totalMinor"> | null {
  if (deductions.length === 0) return totals;
  const byRate = new Map(totals.vatByRate.map((r) => [r.rateBp, { ...r }]));
  for (const deduction of deductions) {
    for (const rate of deduction.vatByRate) {
      const at = byRate.get(rate.rateBp);
      if (!at) return null;
      at.baseMinor -= rate.baseMinor;
      at.vatMinor -= rate.vatMinor;
      if (at.baseMinor < 0 || at.vatMinor < 0) return null;
    }
  }
  const vatByRate = [...byRate.values()];
  const subtotalMinor = vatByRate.reduce((s, r) => s + r.baseMinor, 0);
  const vatMinor = vatByRate.reduce((s, r) => s + r.vatMinor, 0);
  return { vatByRate, subtotalMinor, vatMinor, totalMinor: subtotalMinor + vatMinor };
}

export interface Quote extends DocumentBase {
  status: QuoteStatus;
  /** The box the client signs to accept: frozen when the quote is sent, from the rules of the day. */
  acceptance: { title: string; lines: string[] } | null;
  version: number;
  validUntil: string | null;
  validityDays: number | null;
  terms: string | null;
  sentAt: string | null;
  /** The invoice made from this quote, if any. */
  invoiceId: string | null;
}

/** One row of a list: enough for the table, without lines. */
export interface DocumentSummary {
  id: string;
  kind: "quote" | "standard" | "deposit" | "credit_note";
  number: string | null;
  status: string;
  overdue: boolean;
  clientName: string;
  issueDate: string | null;
  dueDate: string | null;
  totalMinor: number;
  currency: string;
  createdAt: string;
}

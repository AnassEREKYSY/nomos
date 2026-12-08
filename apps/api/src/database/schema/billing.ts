import { sql } from "drizzle-orm";
import {
  boolean,
  char,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { id, money, timestamps } from "./columns.js";
import { clientKind, documentKind, invoiceKind, invoiceStatus, paymentMethod, quoteStatus } from "./enums.js";
import { address, companies, users } from "./identity.js";

/** Every tenant table carries company_id: row-level security filters on it. */
const companyId = () =>
  uuid("company_id")
    .notNull()
    .references(() => companies.id, { onDelete: "cascade" });

export const clients = pgTable(
  "clients",
  {
    id: id(),
    companyId: companyId(),
    kind: clientKind("kind").notNull(),
    name: text("name").notNull(),
    email: text("email"),
    phone: text("phone"),
    ...address,
    vatNumber: text("vat_number"),
    identifiers: jsonb("identifiers").$type<Record<string, string>>().notNull().default({}),
    notes: text("notes"),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    index("clients_company_name_idx").on(t.companyId, t.name),
    // Search by any part of the name, within one company (btree_gin lets company_id join the GIN index).
    index("clients_company_name_trgm_idx").using("gin", t.companyId, sql`${t.name} gin_trgm_ops`),
    // One active client per SIREN in a company. Archived ones don't count, so a client can be re-created.
    uniqueIndex("clients_company_siren_uq")
      .on(t.companyId, sql`(${t.identifiers} ->> 'siren')`)
      .where(sql`${t.archivedAt} IS NULL AND ${t.identifiers} ? 'siren'`),
    // Target of composite foreign keys: a row can only point to a client of its own company.
    unique("clients_company_id_uq").on(t.companyId, t.id),
  ],
);

export const products = pgTable(
  "products",
  {
    id: id(),
    companyId: companyId(),
    name: text("name").notNull(),
    description: text("description"),
    unit: text("unit"),
    unitPriceMinor: money("unit_price_minor").notNull(),
    /** VAT rate in basis points (2000 = 20 %). */
    vatRateBp: smallint("vat_rate_bp").notNull().default(0),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    index("products_company_name_idx").on(t.companyId, t.name),
    index("products_company_name_trgm_idx").using("gin", t.companyId, sql`${t.name} gin_trgm_ops`),
    check("products_price_ck", sql`${t.unitPriceMinor} >= 0`),
    check("products_vat_ck", sql`${t.vatRateBp} BETWEEN 0 AND 10000`),
  ],
);

/**
 * Gapless numbering. A number is taken with UPDATE ... RETURNING inside the transaction that issues the
 * document, so a rollback gives the number back and two concurrent issues can never get the same one.
 */
export const documentSequences = pgTable(
  "document_sequences",
  {
    companyId: companyId(),
    kind: documentKind("kind").notNull(),
    /** "all" when numbering never resets, "2026" when it resets every year. */
    periodKey: text("period_key").notNull(),
    nextValue: integer("next_value").notNull().default(1),
  },
  (t) => [
    primaryKey({ columns: [t.companyId, t.kind, t.periodKey] }),
    check("document_sequences_next_ck", sql`${t.nextValue} >= 1`),
  ],
);

/** Totals shared by quotes and invoices, recomputed by the API from the lines. */
const totals = {
  subtotalMinor: money("subtotal_minor").notNull().default(0),
  vatMinor: money("vat_minor").notNull().default(0),
  totalMinor: money("total_minor").notNull().default(0),
};

/**
 * Snapshots freeze who the parties were and which rules applied when the document was issued,
 * so editing a client or a yearly rule update never rewrites an issued document.
 */
const snapshots = {
  ruleSetIds: uuid("rule_set_ids")
    .array()
    .notNull()
    .default(sql`'{}'::uuid[]`),
  companySnapshot: jsonb("company_snapshot").$type<Record<string, unknown>>(),
  clientSnapshot: jsonb("client_snapshot").$type<Record<string, unknown>>(),
  /** Legal mentions exactly as printed. */
  mentions: jsonb("mentions").$type<{ key: string; text: string }[]>().notNull().default([]),
  /** Whether VAT was charged, frozen when the document is issued or sent. Null while it is a draft. */
  vatCharged: boolean("vat_charged"),
  /**
   * VAT per rate exactly as printed. Usually rate × base, but the credit note that uses up what is left at a rate
   * takes the VAT left, so the credit notes of an invoice add up to its VAT to the cent.
   */
  vatByRate: jsonb("vat_by_rate")
    .$type<{ rateBp: number; baseMinor: number; vatMinor: number }[]>()
    .notNull()
    .default([]),
};

export const quotes = pgTable(
  "quotes",
  {
    id: id(),
    companyId: companyId(),
    clientId: uuid("client_id").notNull(),
    number: text("number"),
    status: quoteStatus("status").notNull().default("draft"),
    /** Bumped on every draft save: the If-Match token, so a stale save is refused even within one millisecond. */
    version: integer("version").notNull().default(1),
    issueDate: date("issue_date"),
    validUntil: date("valid_until"),
    /** Chosen on the draft; validUntil is computed from it when the quote is sent. */
    validityDays: smallint("validity_days"),
    /** The acceptance box printed on the quote ("Bon pour accord"), frozen when the quote is sent. */
    acceptance: jsonb("acceptance").$type<{ title: string; lines: string[] }>(),
    currency: char("currency", { length: 3 }).notNull(),
    ...totals,
    notes: text("notes"),
    terms: text("terms"),
    ...snapshots,
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    unique("quotes_company_id_uq").on(t.companyId, t.id),
    foreignKey({
      name: "quotes_client_fk",
      columns: [t.companyId, t.clientId],
      foreignColumns: [clients.companyId, clients.id],
    }),
    index("quotes_client_idx").on(t.clientId),
    uniqueIndex("quotes_company_number_uq")
      .on(t.companyId, t.number)
      .where(sql`${t.number} IS NOT NULL`),
    index("quotes_company_status_idx").on(t.companyId, t.status, t.issueDate),
    // The quotes list: newest first, keyset on (created_at, id), per company.
    index("quotes_company_created_idx").on(t.companyId, t.createdAt.desc(), t.id.desc()),
    check("quotes_totals_ck", sql`${t.subtotalMinor} >= 0 AND ${t.vatMinor} >= 0 AND ${t.totalMinor} >= 0`),
    check(
      "quotes_sent_ck",
      sql`${t.status} = 'draft' OR (${t.number} IS NOT NULL AND ${t.issueDate} IS NOT NULL AND ${t.sentAt} IS NOT NULL AND ${t.validUntil} IS NOT NULL AND ${t.vatCharged} IS NOT NULL)`,
    ),
    check(
      "quotes_validity_ck",
      sql`${t.validUntil} IS NULL OR ${t.issueDate} IS NULL OR ${t.validUntil} >= ${t.issueDate}`,
    ),
  ],
);

export const invoices = pgTable(
  "invoices",
  {
    id: id(),
    companyId: companyId(),
    clientId: uuid("client_id").notNull(),
    quoteId: uuid("quote_id"),
    kind: invoiceKind("kind").notNull().default("standard"),
    /** For credit notes: the invoice being corrected (composite FK in the security migration). */
    creditedInvoiceId: uuid("credited_invoice_id"),
    /** Assigned when the invoice is issued. A draft has no number. */
    number: text("number"),
    status: invoiceStatus("status").notNull().default("draft"),
    issueDate: date("issue_date"),
    dueDate: date("due_date"),
    /** Delivery or service date, printed when it differs from the issue date. */
    serviceDate: date("service_date"),
    /** What the invoice bills: "services", "goods" or "mixed". Printed where the rules ask for it. */
    operationCategory: text("operation_category").$type<"services" | "goods" | "mixed">(),
    /** On a final invoice: the deposit invoices deducted, frozen at issue (amounts are net of them). */
    depositDeductions: jsonb("deposit_deductions")
      .$type<
        {
          invoiceId: string;
          number: string;
          issueDate: string;
          vatByRate: { rateBp: number; baseMinor: number; vatMinor: number }[];
          subtotalMinor: number;
          vatMinor: number;
          totalMinor: number;
        }[]
      >()
      .notNull()
      .default([]),
    /** Where goods are delivered, when not the client's address. */
    deliveryAddress: jsonb("delivery_address").$type<{
      addressLine1: string;
      addressLine2?: string | null;
      postalCode: string;
      city: string;
      countryCode: string;
    }>(),
    /** Bumped on every draft save: the If-Match token, so a stale save is refused even within one millisecond. */
    version: integer("version").notNull().default(1),
    /** Chosen on the draft; dueDate is computed from it when the invoice is issued. */
    paymentTermDays: smallint("payment_term_days"),
    currency: char("currency", { length: 3 }).notNull(),
    ...totals,
    amountPaidMinor: money("amount_paid_minor").notNull().default(0),
    notes: text("notes"),
    ...snapshots,
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    issuedAt: timestamp("issued_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    unique("invoices_company_id_uq").on(t.companyId, t.id),
    foreignKey({
      name: "invoices_client_fk",
      columns: [t.companyId, t.clientId],
      foreignColumns: [clients.companyId, clients.id],
    }),
    foreignKey({
      name: "invoices_quote_fk",
      columns: [t.companyId, t.quoteId],
      foreignColumns: [quotes.companyId, quotes.id],
    }),
    // One invoice per quote.
    // One final invoice per quote; deposit invoices on it can be several.
    uniqueIndex("invoices_quote_uq")
      .on(t.quoteId)
      .where(sql`${t.quoteId} IS NOT NULL AND ${t.kind} = 'standard'`),
    index("invoices_quote_deposit_idx")
      .on(t.quoteId)
      .where(sql`${t.quoteId} IS NOT NULL AND ${t.kind} = 'deposit'`),
    check("invoices_deposit_quote_ck", sql`${t.kind} <> 'deposit' OR ${t.quoteId} IS NOT NULL`),
    index("invoices_credited_idx")
      .on(t.creditedInvoiceId)
      .where(sql`${t.creditedInvoiceId} IS NOT NULL`),
    uniqueIndex("invoices_company_number_uq")
      .on(t.companyId, t.number)
      .where(sql`${t.number} IS NOT NULL`),
    index("invoices_company_status_due_idx").on(t.companyId, t.status, t.dueDate),
    index("invoices_company_issue_idx").on(t.companyId, t.issueDate),
    // The invoices list: newest first, keyset on (created_at, id), per company. 15 ms → 0,2 ms at 30 000 invoices.
    index("invoices_company_created_idx").on(t.companyId, t.createdAt.desc(), t.id.desc()),
    index("invoices_client_idx").on(t.clientId),
    check("invoices_totals_ck", sql`${t.subtotalMinor} >= 0 AND ${t.vatMinor} >= 0 AND ${t.totalMinor} >= 0`),
    check("invoices_paid_ck", sql`${t.amountPaidMinor} >= 0 AND ${t.amountPaidMinor} <= ${t.totalMinor}`),
    check(
      "invoices_due_ck",
      sql`${t.dueDate} IS NULL OR ${t.issueDate} IS NULL OR ${t.dueDate} >= ${t.issueDate}`,
    ),
    check(
      "invoices_issued_ck",
      sql`${t.status} = 'draft' OR (${t.number} IS NOT NULL AND ${t.issueDate} IS NOT NULL AND ${t.issuedAt} IS NOT NULL)`,
    ),
    check("invoices_vat_regime_ck", sql`${t.status} = 'draft' OR ${t.vatCharged} IS NOT NULL`),
    check("invoices_credit_note_ck", sql`(${t.kind} = 'credit_note') = (${t.creditedInvoiceId} IS NOT NULL)`),
  ],
);

/** Columns shared by quote and invoice lines. Line amounts are computed by the API and stored. */
const lineColumns = {
  id: id(),
  companyId: companyId(),
  position: smallint("position").notNull(),
  description: text("description").notNull(),
  quantity: numeric("quantity", { precision: 12, scale: 3 }).notNull(),
  unit: text("unit"),
  unitPriceMinor: money("unit_price_minor").notNull(),
  discountBp: smallint("discount_bp").notNull().default(0),
  vatRateBp: smallint("vat_rate_bp").notNull().default(0),
  subtotalMinor: money("subtotal_minor").notNull(),
  vatMinor: money("vat_minor").notNull(),
  totalMinor: money("total_minor").notNull(),
};

export const quoteLines = pgTable(
  "quote_lines",
  {
    ...lineColumns,
    quoteId: uuid("quote_id").notNull(),
  },
  (t) => [
    foreignKey({
      name: "quote_lines_quote_fk",
      columns: [t.companyId, t.quoteId],
      foreignColumns: [quotes.companyId, quotes.id],
    }).onDelete("cascade"),
    uniqueIndex("quote_lines_position_uq").on(t.quoteId, t.position),
    check("quote_lines_quantity_ck", sql`${t.quantity} > 0`),
    check(
      "quote_lines_rates_ck",
      sql`${t.discountBp} BETWEEN 0 AND 10000 AND ${t.vatRateBp} BETWEEN 0 AND 10000`,
    ),
    check("quote_lines_amounts_ck", sql`${t.unitPriceMinor} >= 0 AND ${t.subtotalMinor} >= 0`),
  ],
);

export const invoiceLines = pgTable(
  "invoice_lines",
  {
    ...lineColumns,
    invoiceId: uuid("invoice_id").notNull(),
  },
  (t) => [
    foreignKey({
      name: "invoice_lines_invoice_fk",
      columns: [t.companyId, t.invoiceId],
      foreignColumns: [invoices.companyId, invoices.id],
    }).onDelete("cascade"),
    uniqueIndex("invoice_lines_position_uq").on(t.invoiceId, t.position),
    check("invoice_lines_quantity_ck", sql`${t.quantity} > 0`),
    check(
      "invoice_lines_rates_ck",
      sql`${t.discountBp} BETWEEN 0 AND 10000 AND ${t.vatRateBp} BETWEEN 0 AND 10000`,
    ),
    check("invoice_lines_amounts_ck", sql`${t.unitPriceMinor} >= 0 AND ${t.subtotalMinor} >= 0`),
  ],
);

/**
 * Payments received. Never edited or deleted (a database guard refuses it): French rules require payment records
 * to be unalterable. A mistake is corrected by a reversal, a row with the opposite amount that points to the
 * payment it cancels, with a reason. What was paid is the sum of all rows.
 */
export const payments = pgTable(
  "payments",
  {
    id: id(),
    companyId: companyId(),
    invoiceId: uuid("invoice_id").notNull(),
    amountMinor: money("amount_minor").notNull(),
    paidOn: date("paid_on").notNull(),
    method: paymentMethod("method").notNull(),
    reference: text("reference"),
    /** Set on a reversal: the payment it cancels. */
    reversesPaymentId: uuid("reverses_payment_id"),
    /** Why a payment was reversed. Required on a reversal. */
    reason: text("reason"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    foreignKey({
      name: "payments_invoice_fk",
      columns: [t.companyId, t.invoiceId],
      foreignColumns: [invoices.companyId, invoices.id],
    }).onDelete("restrict"),
    unique("payments_company_id_uq").on(t.companyId, t.id),
    foreignKey({
      name: "payments_reverses_fk",
      columns: [t.companyId, t.reversesPaymentId],
      foreignColumns: [t.companyId, t.id],
    }).onDelete("restrict"),
    uniqueIndex("payments_reverses_uq")
      .on(t.reversesPaymentId)
      .where(sql`${t.reversesPaymentId} IS NOT NULL`),
    index("payments_company_invoice_idx").on(t.companyId, t.invoiceId),
    // The home page: cash in by month and the ceilings, by payment date.
    index("payments_company_paid_idx").on(t.companyId, t.paidOn),
    check(
      "payments_amount_ck",
      sql`(${t.reversesPaymentId} IS NULL AND ${t.amountMinor} > 0) OR (${t.reversesPaymentId} IS NOT NULL AND ${t.amountMinor} < 0 AND ${t.reason} IS NOT NULL)`,
    ),
  ],
);

import { pgEnum } from "drizzle-orm/pg-core";

export const legalFormCategory = pgEnum("legal_form_category", ["individual", "company"]);
export const membershipRole = pgEnum("membership_role", ["owner", "admin", "member"]);
export const clientKind = pgEnum("client_kind", ["business", "individual"]);
export const documentKind = pgEnum("document_kind", ["quote", "invoice", "credit_note"]);
export const quoteStatus = pgEnum("quote_status", ["draft", "sent", "accepted", "refused", "expired"]);
export const invoiceKind = pgEnum("invoice_kind", ["standard", "deposit", "credit_note"]);
/** "overdue" is not stored: it is derived from due_date and the outstanding amount. */
export const invoiceStatus = pgEnum("invoice_status", [
  "draft",
  "issued",
  "partially_paid",
  "paid",
  "cancelled",
]);
export const paymentMethod = pgEnum("payment_method", ["bank_transfer", "card", "cash", "cheque", "other"]);

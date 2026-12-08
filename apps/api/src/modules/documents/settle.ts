import type { InvoiceStatus } from "@nomos/shared";

/**
 * The status an issued invoice should have, given its credit notes and payments. The one place that decides it,
 * used after a payment, after undoing one, and after a credit note.
 *
 * - Fully credited and nothing paid: cancelled. (A paid invoice that is credited stays paid: money is owed back,
 *   which is a refund, not a status.)
 * - Paid at least what is left after credit notes: paid.
 * - Something paid: partially paid. Nothing: issued.
 * A cancelled invoice stays cancelled: a payment can't revive it.
 */
export function settledStatus(
  current: InvoiceStatus,
  totalMinor: number,
  creditedMinor: number,
  paidMinor: number,
) {
  if (current === "draft" || current === "cancelled") return current;
  const payable = Math.max(0, totalMinor - creditedMinor);
  if (payable === 0 && paidMinor === 0) return "cancelled";
  if (paidMinor >= payable) return "paid";
  return paidMinor > 0 ? "partially_paid" : "issued";
}

/** What the client still owes. Never negative: an overpayment after a credit note is a refund to make. */
export function amountDue(totalMinor: number, creditedMinor: number, paidMinor: number): number {
  return Math.max(0, totalMinor - creditedMinor - paidMinor);
}

import type { MeasuredThreshold, StructureAdvice } from "./structure.js";

/** The home dashboard's numbers, for the company's calendar year, in its time zone. Amounts in minor units. */
export interface Overview {
  year: number;
  today: string;
  currency: string;
  /** Payments received this year (reversals deducted). */
  cashInMinor: number;
  /** The same, month by month, January first: twelve entries. */
  cashInByMonth: number[];
  /** Invoiced this year, before VAT: issued invoices less issued credit notes. */
  invoicedMinor: number;
  /** Still owed on issued invoices, whatever their year. */
  unpaidMinor: number;
  overdueMinor: number;
  overdueCount: number;
  /** The most overdue invoices first, at most five. */
  overdueInvoices: {
    id: string;
    number: string;
    clientName: string;
    dueDate: string;
    daysLate: number;
    amountDueMinor: number;
  }[];
  /**
   * Yearly ceilings the company's rules define (micro-enterprise, VAT franchise) for its activity, measured
   * against the payments received, before VAT: an estimate to watch, not a tax statement.
   */
  thresholds: MeasuredThreshold[];
  /** What the ceilings mean for the company's structure, and the change to schedule, if any. */
  advice: StructureAdvice[];
}

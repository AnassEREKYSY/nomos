import { UnprocessableEntityException } from "@nestjs/common";
import { type DocumentLine, type DocumentTotals, type LineInput, computeTotals } from "@nomos/shared";
import { type invoiceLines, type quoteLines } from "../../database/schema/index.js";

type LineRow = typeof invoiceLines.$inferSelect | typeof quoteLines.$inferSelect;

/**
 * Prices the lines with the shared totals engine, so the API stores exactly what the browser previewed.
 * The browser never sends amounts: they are always computed here.
 *
 * A draft keeps the rate the user chose even when VAT isn't charged today (`keepRates`), so nothing is lost if
 * the regime changes before it is issued. Issuing reprices with the regime of that day and stores 0 % when VAT
 * isn't charged, so a frozen line never shows a rate that wasn't applied.
 */
export function priceLines(lines: LineInput[], vatCharged: boolean, { keepRates = false } = {}) {
  const totals = computeTotals(lines, vatCharged);
  const rows = lines.map((line, index) => {
    const amounts = totals.lines[index] as (typeof totals.lines)[number];
    return {
      position: index + 1,
      description: line.description,
      quantity: line.quantity,
      unit: line.unit ?? null,
      unitPriceMinor: line.unitPriceMinor,
      discountBp: line.discountBp,
      vatRateBp: vatCharged || keepRates ? line.vatRateBp : 0,
      ...amounts,
    };
  });
  return { rows, totals };
}

export function toLine(row: LineRow): DocumentLine {
  return {
    id: row.id,
    position: row.position,
    description: row.description,
    quantity: String(Number(row.quantity)),
    unit: row.unit,
    unitPriceMinor: row.unitPriceMinor,
    discountBp: row.discountBp,
    vatRateBp: row.vatRateBp,
    subtotalMinor: row.subtotalMinor,
    vatMinor: row.vatMinor,
    totalMinor: row.totalMinor,
  };
}

/** Lines read back as inputs, to recompute totals or copy them onto another document. */
export function toInput(row: LineRow): LineInput {
  return {
    description: row.description,
    quantity: String(Number(row.quantity)),
    unit: row.unit,
    unitPriceMinor: row.unitPriceMinor,
    discountBp: row.discountBp,
    vatRateBp: row.vatRateBp,
  };
}

/** Base and VAT per rate; `notes` counts the credit notes already issued at that rate. */
export type RateAmounts = Map<number, { base: number; vat: number; notes?: number }>;

/**
 * Totals of a credit note, given what is left to credit on its invoice at each rate. Each credit note rounds
 * its own VAT, so three notes of 6,67 € can add up to 20,01 € against 20,00 € charged. The note that uses up the
 * base left at a rate therefore takes exactly the VAT left, and no note ever takes more VAT than is left: the
 * notes of an invoice add up to its VAT to the cent, and it can always be credited in full.
 */
export function creditTotals(totals: DocumentTotals, remaining: RateAmounts): DocumentTotals {
  const vatByRate = totals.vatByRate.map((rate) => {
    const left = remaining.get(rate.rateBp);
    if (!left) return rate;
    if (rate.baseMinor !== left.base) return { ...rate, vatMinor: Math.min(rate.vatMinor, left.vat) };
    // Each earlier note can shift the VAT left by at most a cent of rounding. More than that means the amounts
    // were tampered with or an earlier note is wrong: refuse rather than carry an unexplained amount.
    if (Math.abs(left.vat - rate.vatMinor) > Math.max(1, left.notes ?? 0)) {
      throw new UnprocessableEntityException({
        message: "The VAT left on the invoice doesn't match its base: check the credit notes already issued",
        issues: [{ field: "lines", message: "The VAT left doesn't match the base left" }],
      });
    }
    return { ...rate, vatMinor: left.vat };
  });
  const vatMinor = vatByRate.reduce((sum, rate) => sum + rate.vatMinor, 0);
  return { ...totals, vatByRate, vatMinor, totalMinor: totals.subtotalMinor + vatMinor };
}

/** Adds up per-rate amounts, as stored on documents. */
export function addByRate(
  into: RateAmounts,
  rates: { rateBp: number; baseMinor: number; vatMinor: number }[],
) {
  for (const rate of rates) {
    const sum = into.get(rate.rateBp) ?? { base: 0, vat: 0, notes: 0 };
    into.set(rate.rateBp, {
      base: sum.base + rate.baseMinor,
      vat: sum.vat + rate.vatMinor,
      notes: (sum.notes ?? 0) + 1,
    });
  }
  return into;
}

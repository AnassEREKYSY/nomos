import { type DocumentLine, type LineInput, computeTotals } from "@nomos/shared";
import { type invoiceLines, type quoteLines } from "../../database/schema/index.js";

type LineRow = typeof invoiceLines.$inferSelect | typeof quoteLines.$inferSelect;

/**
 * Prices the lines with the shared totals engine, so the API stores exactly what the browser previewed.
 * The browser never sends amounts: they are always computed here.
 */
export function priceLines(lines: LineInput[], vatCharged: boolean) {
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
      vatRateBp: vatCharged ? line.vatRateBp : 0,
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

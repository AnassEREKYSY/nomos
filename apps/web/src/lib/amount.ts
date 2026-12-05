import { toMinorUnits } from "@nomos/shared";

export type ParsedAmount = { kind: "empty" } | { kind: "invalid" } | { kind: "ok"; cents: number };

/**
 * Reads an amount the way people type it in France and elsewhere: "1 000", "1000,50", "1.000,50",
 * "1,000.50", "1000.5". When both separators appear, the last one is the decimal mark. A lone "." followed by
 * exactly three digits in groups ("1.000") is a thousands separator. Never goes through floats.
 */
export function parseAmount(raw: string): ParsedAmount {
  const value = raw.replace(/[\s\u00a0\u202f\u20ac]/g, "");
  if (value === "") return { kind: "empty" };
  if (!/^\d[\d.,]*$/.test(value)) return { kind: "invalid" };

  const lastComma = value.lastIndexOf(",");
  const lastDot = value.lastIndexOf(".");
  let decimal: string;
  if (lastComma >= 0 && lastDot >= 0) {
    const mark = lastComma > lastDot ? "," : ".";
    const thousands = mark === "," ? "." : ",";
    const [whole = "", fraction] = value.split(mark);
    if (value.split(mark).length > 2 || !/^\d{1,3}(?:[.,]\d{3})*$/.test(whole) || whole.includes(mark)) {
      return { kind: "invalid" };
    }
    decimal = `${whole.split(thousands).join("")}.${fraction ?? ""}`;
  } else if (lastComma >= 0) {
    if (value.split(",").length > 2) return { kind: "invalid" };
    decimal = value.replace(",", ".");
  } else if (lastDot >= 0) {
    decimal = /^\d{1,3}(?:\.\d{3})+$/.test(value) ? value.split(".").join("") : value;
    if (decimal.split(".").length > 2) return { kind: "invalid" };
  } else {
    decimal = value;
  }
  try {
    return { kind: "ok", cents: toMinorUnits(decimal) };
  } catch {
    return { kind: "invalid" };
  }
}

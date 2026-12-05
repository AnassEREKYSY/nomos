import { z } from "zod";

/**
 * Amounts are stored and exchanged as integer minor units (cents) to avoid floating point errors.
 * 12.50 EUR travels as { amountMinor: 1250, currency: "EUR" }.
 */
export const currencyCodeSchema = z
  .string()
  .regex(/^[A-Z]{3}$/, "Currency must be an ISO 4217 code, e.g. EUR");

export const moneySchema = z.object({
  amountMinor: z.number().int().safe(),
  currency: currencyCodeSchema,
});

export type Money = z.infer<typeof moneySchema>;

/** Converts a decimal string ("12.50") into minor units without going through floats. */
export function toMinorUnits(decimal: string, fractionDigits = 2): number {
  const match = /^(-)?(\d+)(?:\.(\d+))?$/.exec(decimal.trim());
  if (!match) {
    throw new Error(`Invalid decimal amount: "${decimal}"`);
  }
  const [, sign, whole = "0", fraction = ""] = match;
  if (fraction.length > fractionDigits) {
    throw new Error(`Too many decimals in "${decimal}" (max ${fractionDigits})`);
  }
  const minor = Number(whole + fraction.padEnd(fractionDigits, "0"));
  if (!Number.isSafeInteger(minor)) {
    throw new Error(`Amount out of range: "${decimal}"`);
  }
  return sign ? -minor : minor;
}

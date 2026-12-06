/** Display helpers. Amounts arrive in minor units (cents) and never pass through floats on the way in. */

const moneyFormats = new Map<string, Intl.NumberFormat>();

export function formatMoney(minor: number, currency: string, locale = "fr-FR"): string {
  const key = `${locale}:${currency}`;
  let format = moneyFormats.get(key);
  if (!format) {
    format = new Intl.NumberFormat(locale, { style: "currency", currency });
    moneyFormats.set(key, format);
  }
  return format.format(minor / 100);
}

/** 2000 → "20 %", 550 → "5,5 %". */
export function formatRate(basisPoints: number, locale = "fr-FR"): string {
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(basisPoints / 100)} %`;
}

/** Cents back to what a person would type in the price field: 45000 → "450,00". */
export function minorToInput(minor: number): string {
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(minor);
  return `${sign}${Math.trunc(abs / 100)},${String(abs % 100).padStart(2, "0")}`;
}

/**
 * Renders a document number from a pattern.
 * Tokens: {YYYY} {YY} {MM} {SEQ:n} (sequence zero-padded to n digits, n between 1 and 10).
 * Example: formatDocumentNumber("F-{YYYY}-{SEQ:5}", 42, new Date("2026-03-01")) === "F-2026-00042"
 */
export function formatDocumentNumber(pattern: string, sequence: number, issueDate: Date): string {
  if (!Number.isSafeInteger(sequence) || sequence < 1) {
    throw new Error(`Invalid sequence: ${sequence}`);
  }
  if (!/\{SEQ:(\d{1,2})\}/.test(pattern)) {
    throw new Error(`Pattern "${pattern}" has no {SEQ:n} token`);
  }
  const year = String(issueDate.getUTCFullYear());
  const month = String(issueDate.getUTCMonth() + 1).padStart(2, "0");
  return pattern
    .replaceAll("{YYYY}", year)
    .replaceAll("{YY}", year.slice(-2))
    .replaceAll("{MM}", month)
    .replace(/\{SEQ:(\d{1,2})\}/g, (_match, digits: string) => {
      const width = Number(digits);
      if (width < 1 || width > 10) throw new Error(`Invalid sequence width: ${digits}`);
      return String(sequence).padStart(width, "0");
    });
}

/** The sequence bucket a document falls into, given the reset rule. */
export function sequencePeriodKey(resetEvery: "never" | "year", issueDate: Date): string {
  return resetEvery === "year" ? String(issueDate.getUTCFullYear()) : "all";
}

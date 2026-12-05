/** One plain sentence per French company type, shown when choosing it. */
export const LEGAL_FORM_NOTES: Record<string, string> = {
  micro: "No VAT by default. Nomos tracks your yearly ceiling and estimates contributions.",
  ei: 'Real regime with VAT. "EI" appears next to your name.',
  eurl: "With VAT. Share capital, RCS and VAT number go on every invoice.",
  sarl: "With VAT. Share capital, RCS and VAT number go on every invoice.",
  sasu: "With VAT. Share capital, RCS and VAT number go on every invoice.",
  sas: "With VAT. Share capital, RCS and VAT number go on every invoice.",
  sa: "With VAT, for larger companies.",
};

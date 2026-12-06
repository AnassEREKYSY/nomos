import { z } from "zod";

/** French SIREN: 9 digits with a Luhn checksum. Spaces are accepted and removed. */
export const sirenSchema = z
  .string()
  .transform((value) => value.replace(/\s+/g, ""))
  .pipe(
    z
      .string()
      .regex(/^\d{9}$/, "A SIREN has 9 digits")
      .refine(isLuhnValid, "This SIREN number is not valid"),
  );

export function isLuhnValid(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let digit = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return sum % 10 === 0;
}

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((value) => (value === "" ? undefined : value))
    .optional();

export const createCompanySchema = z.object({
  countryCode: z.string().regex(/^[A-Z]{2}$/),
  legalFormCode: z.string().min(1).max(40),
  legalName: z.string().trim().min(1, "Enter the legal name").max(200),
  tradeName: optionalText(200),
  identifiers: z
    .record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9]{0,39}$/), z.string().trim().max(100))
    .refine((value) => Object.keys(value).length <= 10, "Too many identifiers")
    // An empty identifier means "not provided".
    .transform((value) => Object.fromEntries(Object.entries(value).filter(([, v]) => v !== "")))
    .default({}),
  vatNumber: optionalText(32),
  shareCapitalMinor: z.number().int().nonnegative().safe().optional(),
  addressLine1: optionalText(200),
  addressLine2: optionalText(200),
  postalCode: optionalText(20),
  city: optionalText(100),
  email: z
    .union([z.literal(""), z.email().max(254)])
    .transform((value) => (value === "" ? undefined : value))
    .optional(),
  phone: optionalText(40),
});

export type CreateCompanyInput = z.infer<typeof createCompanySchema>;

export interface CompanySummary {
  id: string;
  legalName: string;
  countryCode: string;
  legalFormCode: string;
  legalFormName: string;
  /** ISO 4217 code every amount of the company is in, e.g. "EUR". */
  currency: string;
  role: "owner" | "admin" | "member";
}

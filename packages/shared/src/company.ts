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

export const COMPANY_IDENTIFIERS = ["siren", "rcsCity"] as const;

export const createCompanySchema = z.object({
  countryCode: z.string().regex(/^[A-Z]{2}$/),
  legalFormCode: z.string().min(1).max(40),
  legalName: z.string().trim().min(1, "Enter the legal name").max(200),
  tradeName: optionalText(200),
  // Only identifiers the rules know how to print. A new country adds its own keys here.
  identifiers: z
    .partialRecord(z.enum(COMPANY_IDENTIFIERS), z.string().trim().max(100))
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

/**
 * The company's details, replaced whole (PUT): a field left empty is cleared. The country and the company type
 * can't change here: they decide which rules apply to documents already issued.
 */
export const companyProfileSchema = createCompanySchema.omit({ countryCode: true, legalFormCode: true });
export type CompanyProfileInput = z.infer<typeof companyProfileSchema>;

export interface CompanyProfile {
  id: string;
  countryCode: string;
  legalFormCode: string;
  legalFormName: string;
  currency: string;
  legalName: string;
  tradeName: string | null;
  identifiers: Record<string, string>;
  vatNumber: string | null;
  shareCapitalMinor: number | null;
  addressLine1: string | null;
  addressLine2: string | null;
  postalCode: string | null;
  city: string | null;
  email: string | null;
  phone: string | null;
  /** Fields the rules require before a document can be issued. */
  missingFields: string[];
}

export interface CompanySummary {
  id: string;
  /** The company this one continues (a new legal person after an EI became a SASU…), if any. */
  predecessorId: string | null;
  legalName: string;
  countryCode: string;
  legalFormCode: string;
  legalFormName: string;
  /** ISO 4217 code every amount of the company is in, e.g. "EUR". */
  currency: string;
  /** The country's legal time zone: "today" on a document is today there. */
  timeZone: string;
  role: "owner" | "admin" | "member";
}

/**
 * A new company that continues the current one: a new legal person with its own SIREN and numbering (an EI that
 * becomes a SASU, a micro-entrepreneur who founds an EURL). Address and contact details come from the current
 * company; clients and products are copied if asked. The current company stays as it is, with its documents.
 */
export const successorSchema = createCompanySchema
  .omit({
    countryCode: true,
    addressLine1: true,
    addressLine2: true,
    postalCode: true,
    city: true,
    email: true,
    phone: true,
  })
  .extend({
    copyClients: z.boolean().default(true),
    copyProducts: z.boolean().default(true),
    /** Copied products at 0 % get the standard rate when the new company charges VAT. */
    applyStandardRate: z.boolean().default(true),
  });
export type SuccessorInput = z.infer<typeof successorSchema>;

export interface CreatedSuccessor {
  id: string;
  copiedClients: number;
  copiedProducts: number;
  missingFields: string[];
}

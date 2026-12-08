import { z } from "zod";
import { sirenSchema } from "./company.js";

/** Trimmed text where an empty string means "not provided". */
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((value) => (value === "" ? null : value))
    .nullable()
    .optional();

const optionalEmail = z
  .preprocess(
    (value) => (typeof value === "string" ? value.trim() : value),
    z.union([z.literal(""), z.email().max(254)]),
  )
  .transform((value) => (value === "" ? null : value))
  .nullable()
  .optional();

export const clientKinds = ["business", "individual"] as const;
export type ClientKind = (typeof clientKinds)[number];

const clientFields = {
  kind: z.enum(clientKinds),
  name: z.string().trim().min(1, "Enter a name").max(200),
  email: optionalEmail,
  phone: optionalText(40),
  addressLine1: optionalText(200),
  addressLine2: optionalText(200),
  postalCode: optionalText(20),
  city: optionalText(100),
  addressCountryCode: z
    .union([
      z.literal(""),
      z
        .string()
        .trim()
        .toUpperCase()
        .regex(/^[A-Z]{2}$/, "Use a 2-letter country code"),
    ])
    .transform((value) => (value === "" ? null : value))
    .nullable()
    .optional(),
  vatNumber: optionalText(32),
  /** A French business client's SIREN. Checked like the company's own. */
  siren: z
    .union([z.literal(""), sirenSchema])
    .transform((value) => (value === "" ? null : value))
    .nullable()
    .optional(),
  /** A French business without a SIREN (some associations): invoices go out without one, on purpose. */
  noSiren: z.boolean().optional(),
  notes: optionalText(2000),
};

export const createClientSchema = z.object(clientFields);
/** Every field optional: only what is sent changes. `kind` and `name` can't be cleared. */
export const updateClientSchema = z
  .object(clientFields)
  .partial()
  .refine((value) => Object.keys(value).length > 0, "Nothing to update");

export type CreateClientInput = z.infer<typeof createClientSchema>;
export type UpdateClientInput = z.infer<typeof updateClientSchema>;

export interface Client {
  id: string;
  kind: ClientKind;
  name: string;
  email: string | null;
  phone: string | null;
  addressLine1: string | null;
  addressLine2: string | null;
  postalCode: string | null;
  city: string | null;
  addressCountryCode: string | null;
  vatNumber: string | null;
  siren: string | null;
  noSiren: boolean;
  notes: string | null;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Largest price accepted: 10 million in the currency's main unit, in minor units. */
export const MAX_UNIT_PRICE_MINOR = 1_000_000_000;

const productFields = {
  name: z.string().trim().min(1, "Enter a name").max(200),
  description: optionalText(2000),
  unit: optionalText(30),
  unitPriceMinor: z
    .number()
    .int("Prices are stored in cents")
    .min(0, "A price can't be negative")
    .max(MAX_UNIT_PRICE_MINOR, "This price is too high"),
  /** VAT rate in basis points: 2000 = 20 %. */
  vatRateBp: z.number().int().min(0).max(10_000),
};

export const createProductSchema = z.object(productFields);
export const updateProductSchema = z
  .object(productFields)
  .partial()
  .refine((value) => Object.keys(value).length > 0, "Nothing to update");

export type CreateProductInput = z.infer<typeof createProductSchema>;
export type UpdateProductInput = z.infer<typeof updateProductSchema>;

export interface Product {
  id: string;
  name: string;
  description: string | null;
  unit: string | null;
  unitPriceMinor: number;
  vatRateBp: number;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}

export const LIST_LIMIT_MAX = 100;

/** Query string of a list: search, archived or active, keyset cursor. */
export const listQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  archived: z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .default(false),
  limit: z.coerce.number().int().min(1).max(LIST_LIMIT_MAX).default(50),
  /** Opaque. A 200-character name of accents or quotes takes ~800 UTF-8 bytes, more once JSON-escaped. */
  cursor: z.string().max(2048).optional(),
});

export type ListQuery = z.infer<typeof listQuerySchema>;

export interface Page<T> {
  items: T[];
  /** Pass back as `cursor` for the next page; null on the last one. */
  nextCursor: string | null;
}

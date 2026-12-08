import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  char,
  check,
  customType,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { id, money, timestamps } from "./columns.js";
import { membershipRole } from "./enums.js";
import { countries, legalForms, regions } from "./reference.js";

const citext = customType<{ data: string }>({ dataType: () => "citext" });

export const users = pgTable("users", {
  id: id(),
  email: citext("email").notNull().unique(),
  /** Argon2id hash. Never the password. */
  passwordHash: text("password_hash").notNull(),
  fullName: text("full_name").notNull(),
  emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true }),
  failedLoginCount: integer("failed_login_count").notNull().default(0),
  lockedUntil: timestamp("locked_until", { withTimezone: true }),
  lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
  ...timestamps,
});

/** Postal address, reused by companies and clients. */
export const address = {
  addressLine1: text("address_line1"),
  addressLine2: text("address_line2"),
  postalCode: text("postal_code"),
  city: text("city"),
  addressCountryCode: char("address_country_code", { length: 2 }),
};

export const companies = pgTable(
  "companies",
  {
    id: id(),
    countryCode: char("country_code", { length: 2 })
      .notNull()
      .references(() => countries.code),
    regionId: uuid("region_id").references(() => regions.id),
    legalFormId: uuid("legal_form_id")
      .notNull()
      .references(() => legalForms.id),
    legalName: text("legal_name").notNull(),
    tradeName: text("trade_name"),
    /**
     * Country-specific registration identifiers, validated against the rules engine,
     * e.g. { "siren": "123456789", "rcsCity": "Paris" } in France.
     */
    identifiers: jsonb("identifiers").$type<Record<string, string>>().notNull().default({}),
    vatNumber: text("vat_number"),
    shareCapitalMinor: money("share_capital_minor"),
    currency: char("currency", { length: 3 }).notNull(),
    ...address,
    email: text("email"),
    phone: text("phone"),
    /** IBAN/BIC, encrypted by the API (AES-256-GCM) before storage. Never stored in clear. */
    bankDetailsEncrypted: text("bank_details_encrypted"),
    logoPath: text("logo_path"),
    /** What the business mostly does ("sales" or "services"): picks the ceilings that apply. null = not said. */
    activity: text("activity").$type<"sales" | "services">(),
    /**
     * From this date (in the company's country), the business charges VAT although its legal form doesn't by
     * default (a French micro-entrepreneur past the franchise, or who opted in). Documents issued before keep
     * what they printed.
     */
    vatLiableFrom: date("vat_liable_from"),
    /** The company pays VAT when it invoices rather than when it is paid ("option pour les débits"). */
    vatOnDebits: boolean("vat_on_debits").notNull().default(false),
    /**
     * A legal form change that takes effect on `nextLegalFormFrom` (same legal person, same SIREN). Until that
     * date the company keeps `legalFormId`; from it, the next form applies everywhere, without a job to run.
     */
    nextLegalFormId: uuid("next_legal_form_id").references(() => legalForms.id),
    nextLegalFormFrom: date("next_legal_form_from"),
    /** The company this one continues: same owner, new legal person and SIREN (EI → SASU…). */
    predecessorCompanyId: uuid("predecessor_company_id").references((): AnyPgColumn => companies.id, {
      onDelete: "set null",
    }),
    ...timestamps,
  },
  (t) => [
    check("companies_share_capital_ck", sql`${t.shareCapitalMinor} IS NULL OR ${t.shareCapitalMinor} >= 0`),
    check("companies_activity_ck", sql`${t.activity} IS NULL OR ${t.activity} IN ('sales', 'services')`),
    check(
      "companies_next_legal_form_ck",
      sql`(${t.nextLegalFormId} IS NULL) = (${t.nextLegalFormFrom} IS NULL) AND ${t.nextLegalFormId} IS DISTINCT FROM ${t.legalFormId}`,
    ),
  ],
);

/** Every structure change, kept for audits: who scheduled what, from when. Never updated, never deleted. */
export const structureChanges = pgTable(
  "structure_changes",
  {
    id: id(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    kind: text("kind").$type<"vat" | "legal_form" | "cancelled">().notNull(),
    fromLegalFormId: uuid("from_legal_form_id").references(() => legalForms.id),
    toLegalFormId: uuid("to_legal_form_id").references(() => legalForms.id),
    effectiveOn: date("effective_on"),
    changedBy: uuid("changed_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("structure_changes_company_idx").on(t.companyId, t.createdAt),
    check("structure_changes_kind_ck", sql`${t.kind} IN ('vat', 'legal_form', 'cancelled')`),
  ],
);

export const memberships = pgTable(
  "memberships",
  {
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: membershipRole("role").notNull(),
    ...timestamps,
  },
  (t) => [primaryKey({ columns: [t.companyId, t.userId] }), index("memberships_user_idx").on(t.userId)],
);

/**
 * Server-side sessions. The browser holds a random token in an httpOnly cookie; only its SHA-256 is stored,
 * so a database leak does not hand out valid sessions.
 */
export const sessions = pgTable(
  "sessions",
  {
    tokenHash: text("token_hash").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

/** Single-use links sent by email (verify an address, unlock an account). Only the token's hash is stored. */
export const emailTokens = pgTable(
  "email_tokens",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    purpose: text("purpose")
      .$type<"verify" | "unlock" | "change_email" | "reset" | "revert_email">()
      .notNull(),
    email: citext("email").notNull(),
    tokenHash: text("token_hash").notNull().unique("email_tokens_token_hash_uq"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("email_tokens_user_idx").on(table.userId, table.purpose, table.createdAt.desc())],
);

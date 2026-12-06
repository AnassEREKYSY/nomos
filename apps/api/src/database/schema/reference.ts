import { sql } from "drizzle-orm";
import {
  boolean,
  char,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { type RuleSetData } from "@nomos/shared";
import { id, timestamps } from "./columns.js";
import { legalFormCategory } from "./enums.js";

/**
 * Reference data for the rules engine. Global (not tenant-scoped) and read-only for the application role.
 */

export const countries = pgTable("countries", {
  code: char("code", { length: 2 }).primaryKey(), // ISO 3166-1 alpha-2
  name: text("name").notNull(),
  defaultCurrency: char("default_currency", { length: 3 }).notNull(),
  defaultLocale: text("default_locale").notNull(),
  /** IANA zone that decides a document's legal date, e.g. "Europe/Paris". */
  timeZone: text("time_zone").notNull().default("UTC"),
  hasRegions: boolean("has_regions").notNull().default(false),
  /** false = listed in the UI as "coming soon". */
  isAvailable: boolean("is_available").notNull().default(false),
  ...timestamps,
});

export const regions = pgTable(
  "regions",
  {
    id: id(),
    countryCode: char("country_code", { length: 2 })
      .notNull()
      .references(() => countries.code),
    code: text("code").notNull(),
    name: text("name").notNull(),
    ...timestamps,
  },
  (t) => [uniqueIndex("regions_country_code_uq").on(t.countryCode, t.code)],
);

export const legalForms = pgTable(
  "legal_forms",
  {
    id: id(),
    countryCode: char("country_code", { length: 2 })
      .notNull()
      .references(() => countries.code),
    code: text("code").notNull(),
    name: text("name").notNull(),
    shortName: text("short_name").notNull(),
    category: legalFormCategory("category").notNull(),
    isAvailable: boolean("is_available").notNull().default(true),
    sortOrder: smallint("sort_order").notNull().default(0),
    ...timestamps,
  },
  (t) => [uniqueIndex("legal_forms_country_code_uq").on(t.countryCode, t.code)],
);

/**
 * One row = the rules of one scope for one period.
 * Scope: country only, country + region, or country + legal form (+ region).
 * Periods of the same scope never overlap (exclusion constraint in the security migration),
 * so "the rules in force on date D" always has exactly one answer per scope.
 */
export const ruleSets = pgTable(
  "rule_sets",
  {
    id: id(),
    countryCode: char("country_code", { length: 2 })
      .notNull()
      .references(() => countries.code),
    regionId: uuid("region_id").references(() => regions.id),
    legalFormId: uuid("legal_form_id").references(() => legalForms.id),
    validFrom: date("valid_from").notNull(),
    /** Exclusive end. null = still in force. */
    validTo: date("valid_to"),
    data: jsonb("data").$type<RuleSetData>().notNull(),
    /** Where the rules come from (official pages), for audits and yearly updates. */
    sources: text("sources")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    version: integer("version").notNull().default(1),
    ...timestamps,
  },
  (t) => [
    index("rule_sets_lookup_idx").on(t.countryCode, t.legalFormId, t.regionId, t.validFrom),
    check("rule_sets_period_ck", sql`${t.validTo} IS NULL OR ${t.validTo} > ${t.validFrom}`),
  ],
);

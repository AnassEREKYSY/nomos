import { Inject, Injectable } from "@nestjs/common";
import { type CompanyProfileInput, type CompanySummary, type CreateCompanyInput } from "@nomos/shared";
import { and, asc, eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { type DatabaseHandle, withTenant } from "../../database/client.js";
import { DATABASE } from "../../database/database.module.js";
import { companies, countries, legalForms, memberships } from "../../database/schema/index.js";

export interface CompanyRecord {
  id: string;
  countryCode: string;
  /** The legal form in force today, a scheduled change included. */
  legalFormId: string;
  legalFormCode: string;
  legalName: string;
  currency: string;
  timeZone: string;
  vatLiableFrom: string | null;
}

/**
 * The legal form in force today in the company's country: the scheduled one once its date has come. Computed in
 * SQL so lists and joins never show a form that no longer applies; nothing has to run on that date.
 */
export const effectiveLegalFormId = sql<string>`CASE WHEN ${companies.nextLegalFormFrom} <= (now() AT TIME ZONE ${countries.timeZone})::date THEN ${companies.nextLegalFormId} ELSE ${companies.legalFormId} END`;

@Injectable()
export class CompaniesRepository {
  constructor(@Inject(DATABASE) private readonly database: DatabaseHandle) {}

  /**
   * Creates the company and makes the user its owner in ONE transaction, with the new company as tenant
   * context, so row-level security checks both rows and nothing half-created can remain.
   */
  async createWithOwner(
    userId: string,
    legalFormId: string,
    currency: string,
    input: CreateCompanyInput,
  ): Promise<string> {
    const companyId = randomUUID();
    await withTenant(this.database.db, { companyId, userId }, async (tx) => {
      await tx.insert(companies).values({
        id: companyId,
        countryCode: input.countryCode,
        legalFormId,
        legalName: input.legalName,
        tradeName: input.tradeName,
        identifiers: input.identifiers,
        vatNumber: input.vatNumber,
        shareCapitalMinor: input.shareCapitalMinor,
        currency,
        addressLine1: input.addressLine1,
        addressLine2: input.addressLine2,
        postalCode: input.postalCode,
        city: input.city,
        addressCountryCode: input.countryCode,
        email: input.email,
        phone: input.phone,
      });
      await tx.insert(memberships).values({ companyId, userId, role: "owner" });
    });
    return companyId;
  }

  /** The companies the user belongs to. RLS shows memberships of the user only. */
  listForUser(userId: string): Promise<CompanySummary[]> {
    return withTenant(this.database.db, { companyId: null, userId }, (tx) =>
      tx
        .select({
          id: companies.id,
          legalName: companies.legalName,
          countryCode: companies.countryCode,
          legalFormCode: legalForms.code,
          legalFormName: legalForms.shortName,
          currency: companies.currency,
          timeZone: countries.timeZone,
          role: memberships.role,
        })
        .from(memberships)
        .innerJoin(companies, eq(companies.id, memberships.companyId))
        .innerJoin(countries, eq(countries.code, companies.countryCode))
        .innerJoin(legalForms, eq(legalForms.id, effectiveLegalFormId))
        .where(eq(memberships.userId, userId))
        .orderBy(asc(companies.legalName)),
    );
  }

  /** The membership role of a user in a company, or null. Checked BEFORE any tenant context is trusted. */
  async findRole(userId: string, companyId: string): Promise<CompanySummary["role"] | null> {
    const rows = await withTenant(this.database.db, { companyId: null, userId }, (tx) =>
      tx
        .select({ role: memberships.role })
        .from(memberships)
        .where(and(eq(memberships.userId, userId), eq(memberships.companyId, companyId))),
    );
    return rows[0]?.role ?? null;
  }

  async findById(userId: string, companyId: string): Promise<CompanyRecord | null> {
    const rows = await withTenant(this.database.db, { companyId, userId }, (tx) =>
      tx
        .select({
          id: companies.id,
          countryCode: companies.countryCode,
          legalFormId: effectiveLegalFormId,
          legalFormCode: legalForms.code,
          legalName: companies.legalName,
          currency: companies.currency,
          timeZone: countries.timeZone,
          vatLiableFrom: companies.vatLiableFrom,
        })
        .from(companies)
        .innerJoin(countries, eq(countries.code, companies.countryCode))
        .innerJoin(legalForms, eq(legalForms.id, effectiveLegalFormId))
        .where(eq(companies.id, companyId)),
    );
    return rows[0] ?? null;
  }

  /** The full row, with its legal form, for the profile screen. */
  async profile(userId: string, companyId: string) {
    const [row] = await withTenant(this.database.db, { companyId, userId }, (tx) =>
      tx
        .select({
          company: companies,
          legalFormId: effectiveLegalFormId,
          legalFormCode: legalForms.code,
          legalFormName: legalForms.shortName,
          timeZone: countries.timeZone,
        })
        .from(companies)
        .innerJoin(countries, eq(countries.code, companies.countryCode))
        .innerJoin(legalForms, eq(legalForms.id, effectiveLegalFormId))
        .where(eq(companies.id, companyId)),
    );
    return row ?? null;
  }

  /** Replaces the editable details. Empty fields become null. */
  async updateProfile(userId: string, companyId: string, input: CompanyProfileInput): Promise<void> {
    await withTenant(this.database.db, { companyId, userId }, (tx) =>
      tx
        .update(companies)
        .set({
          legalName: input.legalName,
          tradeName: input.tradeName ?? null,
          identifiers: input.identifiers,
          vatNumber: input.vatNumber ?? null,
          shareCapitalMinor: input.shareCapitalMinor ?? null,
          addressLine1: input.addressLine1 ?? null,
          addressLine2: input.addressLine2 ?? null,
          postalCode: input.postalCode ?? null,
          city: input.city ?? null,
          email: input.email ?? null,
          phone: input.phone ?? null,
        })
        .where(eq(companies.id, companyId)),
    );
  }
}

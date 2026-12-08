import { ConflictException, Inject, Injectable } from "@nestjs/common";
import {
  type CompanyProfileInput,
  type CompanySummary,
  type CreateCompanyInput,
  type SuccessorInput,
} from "@nomos/shared";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { type DatabaseHandle, type Transaction, withTenant } from "../../database/client.js";
import { DATABASE } from "../../database/database.module.js";
import {
  clients,
  companies,
  countries,
  legalForms,
  memberships,
  products,
} from "../../database/schema/index.js";

/** Companies one account can own. */
export const MAX_OWNED_COMPANIES = 10;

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
  vatOnDebits: boolean;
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
      await this.assertBelowCap(tx, userId);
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

  /**
   * A new company continuing `fromId`, owned by the user, in ONE transaction: read the current company under its
   * own tenant context, then switch the context to the new company to write it, its owner, and the copies. Row-level
   * security checks every row against the company it belongs to; if anything fails, nothing is left half-made.
   * `vatRateFor` lets the caller give products at 0 % a rate when the new company charges VAT.
   */
  async createSuccessor(
    userId: string,
    fromId: string,
    legalFormId: string,
    input: SuccessorInput,
    vatRateFor: (rateBp: number) => number,
  ): Promise<{
    id: string;
    copiedClients: number;
    copiedProducts: number;
    address: Record<string, string | null>;
  }> {
    return this.database.db.transaction(async (tx) => {
      const setTenant = (companyId: string) =>
        tx.execute(
          sql`SELECT set_config('app.company_id', ${companyId}, true), set_config('app.user_id', ${userId}, true)`,
        );
      await setTenant(fromId);
      const [from] = await tx.select().from(companies).where(eq(companies.id, fromId));
      if (!from) throw new Error("Company not found");
      const fromClients = input.copyClients
        ? await tx
            .select()
            .from(clients)
            .where(and(eq(clients.companyId, fromId), isNull(clients.archivedAt)))
        : [];
      const fromProducts = input.copyProducts
        ? await tx
            .select()
            .from(products)
            .where(and(eq(products.companyId, fromId), isNull(products.archivedAt)))
        : [];

      const id = randomUUID();
      await setTenant(id);
      await this.assertBelowCap(tx, userId);
      await tx.insert(companies).values({
        id,
        countryCode: from.countryCode,
        legalFormId,
        legalName: input.legalName,
        tradeName: input.tradeName,
        identifiers: input.identifiers,
        vatNumber: input.vatNumber,
        shareCapitalMinor: input.shareCapitalMinor,
        currency: from.currency,
        addressLine1: from.addressLine1,
        addressLine2: from.addressLine2,
        postalCode: from.postalCode,
        city: from.city,
        addressCountryCode: from.addressCountryCode,
        email: from.email,
        phone: from.phone,
        activity: from.activity,
        predecessorCompanyId: fromId,
      });
      await tx.insert(memberships).values({ companyId: id, userId, role: "owner" });
      if (fromClients.length > 0) {
        await tx.insert(clients).values(
          fromClients.map(({ id: _id, companyId: _c, createdAt: _a, updatedAt: _u, ...client }) => ({
            ...client,
            companyId: id,
          })),
        );
      }
      if (fromProducts.length > 0) {
        await tx.insert(products).values(
          fromProducts.map(({ id: _id, companyId: _c, createdAt: _a, updatedAt: _u, ...product }) => ({
            ...product,
            vatRateBp: vatRateFor(product.vatRateBp),
            companyId: id,
          })),
        );
      }
      return {
        id,
        copiedClients: fromClients.length,
        copiedProducts: fromProducts.length,
        address: {
          addressLine1: from.addressLine1,
          addressLine2: from.addressLine2,
          postalCode: from.postalCode,
          city: from.city,
          email: from.email,
          phone: from.phone,
        },
      };
    });
  }

  /**
   * Refuses a company past the cap, inside the transaction that creates it, under a lock per user: two creations at
   * the same moment are counted one after the other, so the cap is never passed.
   */
  private async assertBelowCap(tx: Transaction, userId: string): Promise<void> {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`owned-companies:${userId}`}))`);
    const [row] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(memberships)
      .where(and(eq(memberships.userId, userId), eq(memberships.role, "owner")));
    if ((row?.count ?? 0) >= MAX_OWNED_COMPANIES) {
      throw new ConflictException(
        `You already own ${MAX_OWNED_COMPANIES} companies, the most one account can have`,
      );
    }
  }

  /** How many companies the user owns. */
  async ownedCount(userId: string): Promise<number> {
    const [row] = await withTenant(this.database.db, { companyId: null, userId }, (tx) =>
      tx
        .select({ count: sql<number>`count(*)::int` })
        .from(memberships)
        .where(and(eq(memberships.userId, userId), eq(memberships.role, "owner"))),
    );
    return row?.count ?? 0;
  }

  /** Whether one of the user's companies has this SIREN: a second click on "create" mustn't make a twin. */
  async sirenInUseByUser(userId: string, siren: string): Promise<boolean> {
    const rows = await withTenant(this.database.db, { companyId: null, userId }, (tx) =>
      tx
        .select({ id: companies.id })
        .from(memberships)
        .innerJoin(companies, eq(companies.id, memberships.companyId))
        .where(and(eq(memberships.userId, userId), sql`${companies.identifiers} ->> 'siren' = ${siren}`))
        .limit(1),
    );
    return rows.length > 0;
  }

  /** The companies the user belongs to. RLS shows memberships of the user only. */
  listForUser(userId: string): Promise<CompanySummary[]> {
    return withTenant(this.database.db, { companyId: null, userId }, (tx) =>
      tx
        .select({
          id: companies.id,
          predecessorId: companies.predecessorCompanyId,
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
          vatOnDebits: companies.vatOnDebits,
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

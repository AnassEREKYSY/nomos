import { Inject, Injectable } from "@nestjs/common";
import { type ResolvedRules, resolveRules, withVatLiability } from "@nomos/shared";
import { and, asc, eq, gt, isNull, lte, or, sql } from "drizzle-orm";
import { Cache } from "../../common/cache.module.js";
import { type DatabaseHandle } from "../../database/client.js";
import { DATABASE } from "../../database/database.module.js";
import { ruleSets } from "../../database/schema/index.js";

export interface RulesInForce {
  rules: ResolvedRules;
  ruleSetIds: string[];
  /** The country layer alone: where a business that opts into VAT takes its rates from. */
  country: ResolvedRules;
}

/** The regime of a company on one day, as `effectiveRegime` computes it. */
export interface CompanyRegime {
  countryCode: string;
  legalFormId: string;
  vatLiable: boolean;
  /** The company pays VAT on invoicing ("option pour les débits"): its mention prints while VAT is charged. */
  vatOnDebits?: boolean;
}

/**
 * The legal form and VAT status of a company on a day of its country: a scheduled legal form change applies from
 * its date, and VAT from `vatLiableFrom`. Dates are ISO days, so comparing strings compares dates.
 */
export function effectiveRegime(
  company: {
    countryCode: string;
    legalFormId: string;
    nextLegalFormId: string | null;
    nextLegalFormFrom: string | null;
    vatLiableFrom: string | null;
    vatOnDebits?: boolean;
  },
  day: string,
): CompanyRegime {
  const moved =
    company.nextLegalFormId !== null &&
    company.nextLegalFormFrom !== null &&
    company.nextLegalFormFrom <= day;
  return {
    countryCode: company.countryCode,
    legalFormId: moved ? (company.nextLegalFormId as string) : company.legalFormId,
    vatLiable: company.vatLiableFrom !== null && company.vatLiableFrom <= day,
    vatOnDebits: company.vatOnDebits ?? false,
  };
}

const ONE_HOUR = 3_600;

/**
 * Resolves the rules in force for a country and a legal form on a date: the country layer, then the legal form
 * layer. Rule sets change a few times a year, so results are cached per scope and day.
 */
@Injectable()
export class RulesService {
  constructor(
    @Inject(DATABASE) private readonly database: DatabaseHandle,
    private readonly cache: Cache,
  ) {}

  inForce(countryCode: string, legalFormId: string, on: Date = new Date()): Promise<RulesInForce> {
    const day = on.toISOString().slice(0, 10);
    return this.cache.getOrSet(`rules:v2:${countryCode}:${legalFormId}:${day}`, ONE_HOUR, () =>
      this.load(countryCode, legalFormId, day),
    );
  }

  /** The rules a company applies on a day (an ISO day of its country), VAT liability included. */
  async forCompany(regime: CompanyRegime, day: string): Promise<RulesInForce> {
    const inForce = await this.inForce(regime.countryCode, regime.legalFormId, new Date(`${day}T12:00:00Z`));
    const rules = regime.vatLiable ? withVatLiability(inForce.rules, inForce.country) : inForce.rules;
    // A mention that depends on the company's own choice prints only when that choice holds.
    const onDebits = Boolean(regime.vatOnDebits) && rules.vat.charged;
    return {
      ...inForce,
      rules: { ...rules, mentions: rules.mentions.filter((m) => m.when !== "vat_on_debits" || onDebits) },
    };
  }

  private async load(countryCode: string, legalFormId: string, day: string): Promise<RulesInForce> {
    const rows = await this.database.db
      .select({ id: ruleSets.id, legalFormId: ruleSets.legalFormId, data: ruleSets.data })
      .from(ruleSets)
      .where(
        and(
          eq(ruleSets.countryCode, countryCode),
          isNull(ruleSets.regionId),
          or(isNull(ruleSets.legalFormId), eq(ruleSets.legalFormId, legalFormId)),
          lte(ruleSets.validFrom, day),
          or(isNull(ruleSets.validTo), gt(ruleSets.validTo, day)),
        ),
      )
      // Country layer (no legal form) first, then the legal form layer.
      .orderBy(asc(sql`${ruleSets.legalFormId} IS NOT NULL`));
    if (!rows.some((row) => row.legalFormId === null)) {
      throw new Error(`No rules in force for ${countryCode} on ${day}`);
    }
    const countryRow = rows.find((row) => row.legalFormId === null);
    return {
      rules: resolveRules(...rows.map((row) => row.data)),
      ruleSetIds: rows.map((row) => row.id),
      country: resolveRules(countryRow?.data ?? {}),
    };
  }
}
